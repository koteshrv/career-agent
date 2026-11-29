import asyncio

import fetcher.host_limits as hl
import runner


def test_learned_limits_only_slow_a_host_down(monkeypatch):
    rules = {"*.darwinbox.in": {"match": "*.darwinbox.in", "delay_s": 2.0, "concurrency": 1},
             "fast.example.com": {"match": "fast.example.com", "delay_s": 0.1, "concurrency": 9}}
    monkeypatch.setattr(hl, "_rules", lambda *a: rules)
    monkeypatch.setattr(runner, "limits_for", hl.limits_for)
    lim = runner.DomainRateLimiter(min_delay_seconds=1.0, jitter_ratio=0.0, max_domain_concurrency=2)
    assert lim.get_domain_semaphore("acme.darwinbox.in")._value == 1      # learned limit applies
    assert lim.get_domain_semaphore("fast.example.com")._value == 2       # never above the default
    assert lim.get_domain_semaphore("other.example.com")._value == 2      # no rule: default

    async def gap(url):
        await lim.wait(url)
        return lim.scheduled_times[lim.get_domain(url)]
    t1 = asyncio.run(gap("https://acme.darwinbox.in/a"))
    t2 = asyncio.run(gap("https://acme.darwinbox.in/b"))
    assert round(t2 - t1, 1) == 2.0                                       # the host's 2 s, not the 1 s default
    f1 = asyncio.run(gap("https://fast.example.com/a"))
    f2 = asyncio.run(gap("https://fast.example.com/b"))
    assert round(f2 - f1, 1) == 1.0                                       # a smaller learned delay does not speed up
