#!/usr/bin/env python3
"""
scripts/benchmark_playwright.py — Empirical Load & Concurrency Benchmark for Playwright
"""

import argparse
import asyncio
import sys
from pathlib import Path

# Ensure repo root is on sys.path
REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT))

from fetcher.benchmark import run_benchmark


def main():
    parser = argparse.ArgumentParser(description="Empirical Playwright Hardware Benchmark")
    parser.add_argument(
        "--levels",
        type=str,
        default="2,4,6,8",
        help="Comma-separated concurrency tiers to evaluate (default: 2,4,6,8)",
    )
    parser.add_argument(
        "--cooldown",
        type=int,
        default=3,
        help="Cooldown seconds between tiers (default: 3)",
    )
    args = parser.parse_args()

    tiers = [int(x.strip()) for x in args.levels.split(",") if x.strip().isdigit()]
    asyncio.run(run_benchmark(tiers, cooldown_sec=args.cooldown))


if __name__ == "__main__":
    main()
