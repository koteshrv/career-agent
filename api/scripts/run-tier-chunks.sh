#!/usr/bin/env bash
# scripts/run-tier-chunks.sh
#
# Runs logo extraction for a specified tier in chunks of 100 companies.
# Enforces strict memory rules:
# - Fresh node process per chunk with NODE_OPTIONS=--max-old-space-size=512
# - Checks available memory before each chunk (requires > 2500 MB)
# - Resumes automatically if chunk output file already exists
# - Automatically finalizes and generates contact sheets when done

set -euo pipefail

TIER="${1:-2}"
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRATCH_DIR="$REPO_DIR/scratch/tier${TIER}"
COMPANIES_FILE="$REPO_DIR/scratch/companies-tier${TIER}.json"
CHUNK_SIZE=100
MAX_CHUNKS_PER_RUN="${MAX_CHUNKS_PER_RUN:-6}" # Default 6 chunks per batch to stay under 600s
MAX_ATTEMPTED="${MAX_ATTEMPTED:-6000}"         # Stop after ~6,000 companies attempted
MAX_ACCEPTED="${MAX_ACCEPTED:-2500}"           # Stop when accepted logos exceed ~2,500
CONCURRENCY="${CONCURRENCY:-6}"
RATE="${RATE:-6}"

if [ ! -f "$COMPANIES_FILE" ]; then
  echo "Error: Companies file $COMPANIES_FILE not found! Run scripts/prepare_tier_companies.py first." >&2
  exit 1
fi

TOTAL_COMPANIES=$(python3 -c "import json; print(len(json.load(open('$COMPANIES_FILE'))))")
mkdir -p "$SCRATCH_DIR"

echo "================================================================"
echo "Starting Tier $TIER Logo Extraction"
echo "Target Companies: $TOTAL_COMPANIES"
echo "Chunk Size:       $CHUNK_SIZE"
echo "Concurrency:      $CONCURRENCY (Rate: $RATE req/s)"
echo "Scratch Dir:      $SCRATCH_DIR"
echo "Companies File:   $COMPANIES_FILE"
if [ "$MAX_CHUNKS_PER_RUN" -gt 0 ]; then
  echo "Max Chunks Limit: $MAX_CHUNKS_PER_RUN per run"
fi
if [ "$MAX_ATTEMPTED" -gt 0 ]; then
  echo "Max Attempted:    $MAX_ATTEMPTED companies"
fi
if [ "$MAX_ACCEPTED" -gt 0 ]; then
  echo "Max Accepted:     $MAX_ACCEPTED logos"
fi
echo "================================================================"

processed_in_batch=0

for ((offset=0; offset<TOTAL_COMPANIES; offset+=CHUNK_SIZE)); do
  # Termination condition 1: Attempted companies limit
  if [ "$MAX_ATTEMPTED" -gt 0 ] && [ "$offset" -ge "$MAX_ATTEMPTED" ]; then
    echo "==> Reached limit of $MAX_ATTEMPTED companies attempted (offset $offset). Halting chunk extraction."
    break
  fi

  CHUNK_FILE="$SCRATCH_DIR/chunk_${offset}.json"

  # 1. Resume check
  if [ -s "$CHUNK_FILE" ]; then
    echo "==> [Offset $offset] Already completed ($CHUNK_FILE exists). Skipping."
    continue
  fi

  # 2. Memory check
  AVAIL_MEM=$(free -m | awk '/Mem:/ { print $7 }')
  echo "==> [Offset $offset] Available memory: ${AVAIL_MEM} MB (Threshold: 2500 MB)"
  if [ "$AVAIL_MEM" -lt 2500 ]; then
    echo "WARNING: Available memory (${AVAIL_MEM} MB) is below 2500 MB threshold. Pausing 10s to see if it frees..."
    sleep 10
    AVAIL_MEM=$(free -m | awk '/Mem:/ { print $7 }')
    if [ "$AVAIL_MEM" -lt 2500 ]; then
      echo "ERROR: Available memory (${AVAIL_MEM} MB) is still below 2500 MB. Halting cleanly." >&2
      exit 2
    fi
  fi

  echo "==> Running chunk at offset $offset (limit $CHUNK_SIZE)..."
  NODE_OPTIONS="--max-old-space-size=512" npx tsx "$REPO_DIR/scripts/logo-from-job-page.ts" \
    --companies-file="$COMPANIES_FILE" \
    --limit="$CHUNK_SIZE" \
    --offset="$offset" \
    --concurrency="$CONCURRENCY" \
    --rate="$RATE" \
    --scratch-dir="$SCRATCH_DIR" \
    --chunk-output="$CHUNK_FILE"

  if [ ! -s "$CHUNK_FILE" ]; then
    echo "ERROR: Chunk output $CHUNK_FILE was not generated or is empty!" >&2
    exit 1
  fi

  # Termination condition 2: Accepted logos limit
  if [ "$MAX_ACCEPTED" -gt 0 ]; then
    TOTAL_SUCC=$(python3 -c "
import glob, json
s = 0
for f in glob.glob('$SCRATCH_DIR/chunk_*.json'):
    try: s += sum(1 for x in json.load(open(f)) if x.get('status') == 'SUCCESS')
    except: pass
print(s)
")
    echo "==> Total successful extractions so far: $TOTAL_SUCC / $MAX_ACCEPTED"
    if [ "$TOTAL_SUCC" -ge "$MAX_ACCEPTED" ]; then
      echo "==> Reached target of $MAX_ACCEPTED accepted logos ($TOTAL_SUCC). Halting chunk extraction."
      break
    fi
  fi

  processed_in_batch=$((processed_in_batch + 1))
  if [ "$MAX_CHUNKS_PER_RUN" -gt 0 ] && [ "$processed_in_batch" -ge "$MAX_CHUNKS_PER_RUN" ]; then
    echo "==> Reached batch limit of $MAX_CHUNKS_PER_RUN chunks. Exiting cleanly."
    exit 0
  fi

  sleep 1
done

echo ""
echo "================================================================"
echo "All chunks for Tier $TIER completed! Finalizing..."
echo "================================================================"

npx tsx "$REPO_DIR/scripts/logo-from-job-page.ts" \
  --finalize \
  --scratch-dir="$SCRATCH_DIR"

echo "==> Tier $TIER chunk extraction finished successfully."
