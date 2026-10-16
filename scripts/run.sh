#!/bin/bash

lsof -t -i:8000 -i:5173 2>/dev/null | xargs -r kill -9 2>/dev/null || true

# Change to the project root directory
cd "$(dirname "$0")/.."

# Start FastAPI Backend first
echo "🚀 Starting FastAPI Backend..."
source venv/bin/activate

# LOG_LEVEL controls verbosity: DEBUG=verbose (testing), INFO=default (production)
export LOG_LEVEL=INFO

# Suppress ChromaDB telemetry logs
export ANONYMIZED_TELEMETRY=True

# Create dump directory if it doesn't exist
mkdir -p .data/dump
TS=$(date +%s)

# Run uvicorn in the background with reload, keep output in console AND save to dump/
# Exclude log and db files from triggering reloads to prevent an infinite reload loop!
venv/bin/python3 -m uvicorn backend.main:app --reload --reload-dir backend --reload-exclude ".data" --reload-exclude "dump" --reload-exclude "*.log" --reload-exclude "*.db*" --port 8000 2>&1 | tee ".data/dump/run_$TS.log" &
BACKEND_PID=$!

# Wait until the health endpoint answers
while ! curl -s http://127.0.0.1:8000/healthz > /dev/null 2>&1; do
  sleep 0.5
done

# Start the web UI (web/) in selfhosted mode — its vite proxy sends /api to :8000
echo "✨ Starting the web UI..."
cd web
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"
VITE_APP_MODE=selfhosted npm run dev &
FRONTEND_PID=$!

echo "====================================="
echo "✅ Backend running on http://localhost:8000"
echo "✅ Web UI running on http://localhost:5173"
echo "====================================="
echo "Press Ctrl+C to stop both servers."
cleanup() {
  echo -e "\n🛑 Stopping Career Agent..."
  # Kill child background jobs
  kill "$BACKEND_PID" "$FRONTEND_PID" 2>/dev/null
  # Kill the entire process group
  kill -- -$$ 2>/dev/null
  # Guarantee ports 8000 and 5173 are freed
  lsof -t -i:8000 2>/dev/null | xargs -r kill -9 2>/dev/null
  lsof -t -i:5173 2>/dev/null | xargs -r kill -9 2>/dev/null
  exit 0
}

trap "kill $BACKEND_PID $FRONTEND_PID; exit" INT TERM
trap cleanup INT TERM EXIT
wait
