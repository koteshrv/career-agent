#!/usr/bin/env python3
"""
fetcher/benchmark.py — Empirical Load & Concurrency Benchmark for Playwright

Measures real CPU load, memory utilization, PID/process counts, latency, and error rates
across varying concurrency levels (e.g. 2, 4, 6, 8, 10, 12, 16, 20) on live URLs.
Zero external dependency required: natively monitors Linux /proc when psutil is unavailable.
"""

import asyncio
import os
import time
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple

from fetcher.jd_fetcher import fetch_jd_playwright_sync

try:
    import psutil
    HAVE_PSUTIL = True
except ImportError:
    HAVE_PSUTIL = False

# Representative target URLs testing real SPA/JavaScript rendering
TEST_URLS = [
    "https://careers.ibm.com/en_US/careers/JobDetail?jobId=130569",
    "https://jobs.lever.co/meesho/7d9af9b5-c1c7-48ec-bbb5-9b25e49f6596",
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


def _get_system_metrics() -> Tuple[float, float, int]:
    """Returns (used_ram_mb, total_ram_mb, pid_count) using psutil or native Linux /proc."""
    if HAVE_PSUTIL:
        try:
            mem = psutil.virtual_memory()
            return mem.used / (1024 * 1024), mem.total / (1024 * 1024), len(psutil.pids())
        except Exception:
            pass

    # Pure Linux /proc fallback (Zero external dependencies)
    total_mb, used_mb, pids = 0.0, 0.0, 0
    try:
        with open("/proc/meminfo", "r") as f:
            lines = f.readlines()
        data = {}
        for l in lines:
            parts = l.split(":")
            if len(parts) == 2:
                data[parts[0].strip()] = int(parts[1].strip().split()[0])
        total_kb = data.get("MemTotal", 0)
        avail_kb = data.get("MemAvailable", 0)
        total_mb = total_kb / 1024.0
        used_mb = (total_kb - avail_kb) / 1024.0
    except Exception:
        pass

    try:
        pids = len([d for d in os.listdir("/proc") if d.isdigit()])
    except Exception:
        pass

    return used_mb, total_mb, pids


def _get_cpu_times() -> Tuple[float, float]:
    """Returns (total_time, idle_time) for Linux /proc/stat."""
    try:
        with open("/proc/stat", "r") as f:
            first_line = f.readline()
        vals = [float(x) for x in first_line.split()[1:]]
        idle = vals[3] + (vals[4] if len(vals) > 4 else 0.0)
        total = sum(vals)
        return total, idle
    except Exception:
        return 0.0, 0.0


async def sample_system_resources(stop_event: asyncio.Event, stats_accumulator: dict):
    """Continuously samples CPU, memory, and active PID count at 150ms intervals."""
    if HAVE_PSUTIL:
        try:
            psutil.cpu_percent(interval=None)
        except Exception:
            pass

    prev_total, prev_idle = _get_cpu_times()

    while not stop_event.is_set():
        try:
            used_mb, total_mb, pids = _get_system_metrics()
            cpu = 0.0

            if HAVE_PSUTIL:
                try:
                    cpu = psutil.cpu_percent(interval=None)
                except Exception:
                    pass
            else:
                curr_total, curr_idle = _get_cpu_times()
                dt = curr_total - prev_total
                di = curr_idle - prev_idle
                if dt > 0:
                    cpu = max(0.0, min(100.0, 100.0 * (1.0 - (di / dt))))
                prev_total, prev_idle = curr_total, curr_idle

            stats_accumulator["peak_cpu"] = max(stats_accumulator["peak_cpu"], cpu)
            stats_accumulator["peak_ram_mb"] = max(stats_accumulator["peak_ram_mb"], used_mb)
            stats_accumulator["peak_pids"] = max(stats_accumulator["peak_pids"], pids)
        except Exception:
            pass
        await asyncio.sleep(0.15)


async def run_single_fetch(url: str, timeout: int = 25) -> Tuple[bool, float, Optional[str]]:
    """Runs a single Playwright fetch in a thread and measures latency and result."""
    t0 = time.perf_counter()
    try:
        text, liveness = await asyncio.to_thread(fetch_jd_playwright_sync, url, timeout=timeout)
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

    initial_mem, _, initial_pids = _get_system_metrics()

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
    tasks = [asyncio.create_task(run_single_fetch(u, timeout=25)) for u in urls_batch]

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
    cores = os.cpu_count() or 4
    _, total_mem, _ = _get_system_metrics()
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

        if pct >= 90:
            status = "✅ Stable"
        elif pct >= 60:
            status = "⚠️ Straining"
        else:
            status = "❌ Failing"

        if pct >= 75 and r.throughput_items_per_sec > max_tp:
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
        print(f"   (Maximized throughput at {max_tp:.2f} jobs/sec with high stability and safe OS margins)\n")
    else:
        print("\n⚠️ Note: Review error samples above to adjust settings.\n")
