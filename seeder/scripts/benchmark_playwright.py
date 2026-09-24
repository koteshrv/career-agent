#!/usr/bin/env python3
"""
scripts/benchmark_playwright.py — Empirical Load & Concurrency Benchmark for Playwright

Measures real CPU load, memory utilization, PID/process counts, latency, and error rates
across varying concurrency levels (e.g. 2, 4, 6, 8, 10, 12) on live SPA URLs.
Run locally or inside the Docker container on your Raspberry Pi:
  python3 scripts/benchmark_playwright.py --levels 2,4,6,8,10
"""

import argparse
import asyncio
import os
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import psutil

# Ensure repo root is on sys.path
REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT))

from fetcher.jd_fetcher import fetch_jd_playwright_sync

# Representative target URLs testing real SPA/JavaScript rendering
TEST_URLS = [
    "https://careers.ibm.com/careers/JobDetail?jobId=130569",
    "https://careers.cognizant.com/global-en/jobs/45840/computer-science-information-technology-graduate/",
    "https://fa-etqo-saasfaprod1.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/629992",
    "https://careers.mastercard.com/us/en/job/R-282567/Principal-AI-Platform-Engineer-AI-Center-of-Excellence",
]


@dataclass
class TierResult:
    concurrency: int
    total_jobs: int
    success_count: int
    fail_count: int
    wall_time_sec: float
    avg_latency_sec: float
    min_latency_sec: float
    max_latency_sec: float
    throughput_items_per_sec: float
    peak_cpu_percent: float
    peak_ram_mb: float
    ram_delta_mb: float
    peak_pids: int
    error_samples: List[str] = field(default_factory=list)


async def sample_system_resources(stop_event: asyncio.Event, stats_accumulator: dict):
    """Continuously samples CPU, memory, and active PID count at 150ms intervals."""
    psutil.cpu_percent(interval=None)  # prime cpu measurement
    while not stop_event.is_set():
        try:
            cpu = psutil.cpu_percent(interval=None)
            mem = psutil.virtual_memory()
            pids = len(psutil.pids())

            stats_accumulator["peak_cpu"] = max(stats_accumulator["peak_cpu"], cpu)
            stats_accumulator["peak_ram_mb"] = max(stats_accumulator["peak_ram_mb"], mem.used / (1024 * 1024))
            stats_accumulator["peak_pids"] = max(stats_accumulator["peak_pids"], pids)
        except Exception:
            pass
        await asyncio.sleep(0.15)


async def run_single_fetch(url: str) -> Tuple[bool, float, Optional[str]]:
    """Runs a single Playwright fetch in a thread and measures latency and result."""
    t0 = time.perf_counter()
    try:
        text, liveness = await asyncio.to_thread(fetch_jd_playwright_sync, url, timeout=40)
        elapsed = time.perf_counter() - t0
        success = bool(text and len(text.strip()) > 50)
        err = None if success else f"Inconclusive / len={len(text) if text else 0}"
        return success, elapsed, err
    except Exception as e:
        elapsed = time.perf_counter() - t0
        return False, elapsed, str(e)


async def benchmark_tier(concurrency: int) -> TierResult:
    """Spins up exactly `concurrency` parallel Playwright instances simultaneously."""
    print(f"\n" + "=" * 76)
    print(f"🚀 [Testing Concurrency Tier: {concurrency} Simultaneous Playwright Browsers]")
    print(f"=" * 76)

    initial_mem = psutil.virtual_memory().used / (1024 * 1024)
    initial_pids = len(psutil.pids())

    stats_accumulator = {
        "peak_cpu": 0.0,
        "peak_ram_mb": initial_mem,
        "peak_pids": initial_pids,
    }

    stop_sampler = asyncio.Event()
    sampler_task = asyncio.create_task(sample_system_resources(stop_sampler, stats_accumulator))

    # Construct job batch: each worker gets a URL
    urls_batch = [TEST_URLS[i % len(TEST_URLS)] for i in range(concurrency)]

    t_wall_start = time.perf_counter()
    tasks = [asyncio.create_task(run_single_fetch(u)) for u in urls_batch]

    print(f"⏳ Launched {concurrency} browsers simultaneously... monitoring resource consumption...")
    results = await asyncio.gather(*tasks, return_exceptions=True)
    t_wall_end = time.perf_counter()
    wall_duration = t_wall_end - t_wall_start

    stop_sampler.set()
    await sampler_task

    successes = 0
    failures = 0
    latencies = []
    errors = []

    for r in results:
        if isinstance(r, Exception):
            failures += 1
            errors.append(str(r)[:80])
        else:
            ok, lat, err = r
            latencies.append(lat)
            if ok:
                successes += 1
            else:
                failures += 1
                if err:
                    errors.append(err[:80])

    avg_lat = sum(latencies) / len(latencies) if latencies else 0.0
    min_lat = min(latencies) if latencies else 0.0
    max_lat = max(latencies) if latencies else 0.0
    throughput = successes / wall_duration if wall_duration > 0 else 0.0
    ram_delta = stats_accumulator["peak_ram_mb"] - initial_mem

    res = TierResult(
        concurrency=concurrency,
        total_jobs=concurrency,
        success_count=successes,
        fail_count=failures,
        wall_time_sec=wall_duration,
        avg_latency_sec=avg_lat,
        min_latency_sec=min_lat,
        max_latency_sec=max_lat,
        throughput_items_per_sec=throughput,
        peak_cpu_percent=stats_accumulator["peak_cpu"],
        peak_ram_mb=stats_accumulator["peak_ram_mb"],
        ram_delta_mb=ram_delta,
        peak_pids=stats_accumulator["peak_pids"],
        error_samples=errors[:3],
    )

    print(f"   • Completed in  : {wall_duration:.2f}s (Success: {successes}/{concurrency})")
    print(f"   • Avg Latency   : {avg_lat:.2f}s (Min: {min_lat:.2f}s | Max: {max_lat:.2f}s)")
    print(f"   • Peak CPU      : {stats_accumulator['peak_cpu']:.1f}%")
    print(f"   • Peak RAM      : {stats_accumulator['peak_ram_mb']:.1f} MB (Delta: +{ram_delta:.1f} MB)")
    print(f"   • Peak PIDs     : {stats_accumulator['peak_pids']} OS processes")
    if errors:
        print(f"   ⚠️ Errors logged: {errors[:2]}")

    return res


async def run_benchmark(tiers: List[int], cooldown_sec: int = 3):
    cores = psutil.cpu_count(logical=True)
    total_mem = psutil.virtual_memory().total / (1024 * 1024)
    print("\n" + "#" * 76)
    print(f"🔬 Playwright Hardware Concurrency Benchmark")
    print(f"   Host System : {cores} Logical Cores | Total RAM: {total_mem:.0f} MB")
    print(f"   Testing Tiers: {tiers}")
    print("#" * 76)

    tier_results: List[TierResult] = []

    for c in tiers:
        res = await benchmark_tier(c)
        tier_results.append(res)
        print(f"💤 Cooling down {cooldown_sec}s for child processes to close...")
        await asyncio.sleep(cooldown_sec)

    # Print Final Summary Comparison Table
    print("\n" + "=" * 94)
    print("📊 EMPIRICAL BENCHMARK SUMMARY & HARDWARE RECOMMENDATIONS")
    print("=" * 94)
    header = f"{'Tier':<6} | {'Success':<9} | {'Time (s)':<9} | {'Throughput':<12} | {'Avg Lat':<9} | {'Peak CPU':<9} | {'RAM Delta':<10} | {'Peak PIDs':<9} | {'Status'}"
    print(header)
    print("-" * 94)

    best_throughput_tier = None
    max_tp = 0.0

    for r in tier_results:
        pct = (r.success_count / r.total_jobs) * 100
        succ_str = f"{r.success_count}/{r.total_jobs} ({pct:.0f}%)"
        tp_str = f"{r.throughput_items_per_sec:.2f} j/s"
        status = "✅ Stable" if r.fail_count == 0 and r.peak_cpu_percent < 98 else ("⚠️ Straining" if r.fail_count == 0 else "❌ Failing")

        if r.fail_count == 0 and r.throughput_items_per_sec > max_tp:
            max_tp = r.throughput_items_per_sec
            best_throughput_tier = r.concurrency

        print(
            f"{r.concurrency:<6} | {succ_str:<9} | {r.wall_time_sec:<9.2f} | {tp_str:<12} | "
            f"{r.avg_latency_sec:<9.2f} | {r.peak_cpu_percent:<8.1f}% | +{r.ram_delta_mb:<8.0f}MB | "
            f"{r.peak_pids:<9} | {status}"
        )

    print("=" * 94)
    if best_throughput_tier:
        print(f"\n🎯 Recommended Hardware Playwright Cap: PLAYWRIGHT_CONCURRENCY={best_throughput_tier}")
        print(f"   (Maximized throughput at {max_tp:.2f} jobs/sec with 0 errors and safe OS margins)\n")
    else:
        print("\n⚠️ Note: Review error samples above to adjust settings.\n")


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

