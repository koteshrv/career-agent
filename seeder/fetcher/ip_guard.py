"""
fetcher/ip_guard.py - refuse to connect to non-public addresses (Python twin of sources/providers/_ip-guard.mjs).

A job URL comes from a board or a downloaded catalog, so it is untrusted: `http://192.168.1.1/...`, or a public page
that redirects to `http://169.254.169.254/` (cloud metadata), must never be fetched from the user's network. The check
runs at CONNECT time inside the httpx transport, on the address actually dialled: every redirect hop opens its own
connection and is checked, and a name that answers public-then-private (DNS rebinding) cannot slip past a pre-flight.

On in the self-host crawler (CRAWLER_MODE=selfhost); the hosted pipeline is unchanged (it runs behind the VPN).
CAREERAGENT_FIXTURE_ORIGIN (test-only, set by whoever starts the process) is the one host:port allowed through.
"""
import asyncio
import ipaddress
import os
import socket
from typing import Awaitable, Callable, List, Optional
from urllib.parse import urlsplit

import httpcore
import httpx

# The same ranges as _ip-guard.mjs V4_BLOCKED, plus its IPv6 rules.
_V4_BLOCKED = [ipaddress.ip_network(n) for n in (
    "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
    "192.0.0.0/24", "192.168.0.0/16", "198.18.0.0/15", "224.0.0.0/4", "240.0.0.0/4")]
_V6_BLOCKED = [ipaddress.ip_network(n) for n in ("::/128", "::1/128", "fc00::/7", "fe80::/10", "ff00::/8")]


class BlockedAddress(Exception):
    """A connection to a private, loopback, link-local, CGNAT, metadata or reserved address was refused."""


def is_blocked_address(address: str) -> bool:
    """True for every address a crawler must never dial; also for anything that is not a clean IP literal."""
    try:
        ip = ipaddress.ip_address(str(address).split("%")[0].strip())
    except ValueError:
        return True  # not an address: refuse to guess
    if ip.version == 6:
        v4 = ip.ipv4_mapped or (ipaddress.IPv4Address(int(ip)) if int(ip) >> 32 == 0 and int(ip) > 1 else None)  # ::ffff:a.b.c.d, ::a.b.c.d
        if v4 is not None:
            return is_blocked_address(str(v4))
        return any(ip in n for n in _V6_BLOCKED)
    return any(ip in n for n in _V4_BLOCKED)


def enabled() -> bool:
    return os.environ.get("CRAWLER_MODE") == "selfhost"


def _fixture_hostport() -> Optional[tuple]:
    origin = os.environ.get("CAREERAGENT_FIXTURE_ORIGIN")
    if not origin:
        return None
    u = urlsplit(origin)
    return (u.hostname, u.port or (443 if u.scheme == "https" else 80))


Resolver = Callable[[str, int], Awaitable[List[str]]]


async def _system_resolve(host: str, port: int) -> List[str]:
    infos = await asyncio.get_running_loop().getaddrinfo(host, port, type=socket.SOCK_STREAM)
    return [info[4][0] for info in infos]


class GuardedBackend(httpcore.AsyncNetworkBackend):
    """Resolves the host itself, refuses the connection when ANY answer is non-public, then dials that checked address
    (TLS still verifies and sends SNI for the original hostname: httpcore takes it from the request origin)."""

    def __init__(self, resolver: Optional[Resolver] = None, inner: Optional[httpcore.AsyncNetworkBackend] = None):
        self._resolve = resolver or _system_resolve
        self._inner = inner or httpcore.AnyIOBackend()

    async def connect_tcp(self, host, port, timeout=None, local_address=None, socket_options=None):
        if (host, port) == _fixture_hostport():
            return await self._inner.connect_tcp(host, port, timeout=timeout, local_address=local_address, socket_options=socket_options)
        try:
            addresses = [str(ipaddress.ip_address(host.strip("[]")))]  # an IP literal is judged as written
        except ValueError:
            addresses = await self._resolve(host, port)
        bad = [a for a in addresses if is_blocked_address(a)]
        if bad or not addresses:
            raise BlockedAddress(f"refusing to connect to {host}: resolves to non-public address {bad[0] if bad else '(none)'}")
        return await self._inner.connect_tcp(addresses[0], port, timeout=timeout, local_address=local_address, socket_options=socket_options)

    async def connect_unix_socket(self, *args, **kwargs):
        raise BlockedAddress("unix sockets are never dialled by the crawler")

    async def sleep(self, seconds: float) -> None:
        await self._inner.sleep(seconds)


def guarded_client(resolver: Optional[Resolver] = None, **kwargs) -> httpx.AsyncClient:
    """An httpx.AsyncClient whose every connection, redirects included, goes through GuardedBackend. No proxy from the
    environment (trust_env=False): a proxy would resolve the destination where we cannot check it."""
    transport = httpx.AsyncHTTPTransport()
    transport._pool._network_backend = GuardedBackend(resolver)  # httpx has no public hook for the network backend
    return httpx.AsyncClient(transport=transport, trust_env=False, **kwargs)


def client(**kwargs) -> httpx.AsyncClient:
    """guarded_client() in the self-host crawler, a plain httpx.AsyncClient elsewhere (hosted pipeline unchanged)."""
    return guarded_client(**kwargs) if enabled() else httpx.AsyncClient(**kwargs)
