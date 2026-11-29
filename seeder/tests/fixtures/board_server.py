#!/usr/bin/env python3
"""
A local stand-in for the public Greenhouse and Lever board APIs, so the self-host crawler runs end to end offline
(tests/test_selfhost.py, and the career-agent front door's smoke test).

Point the provider layer at it with CAREERAGENT_FIXTURE_ORIGIN=http://<host>:<port> (sources/providers/_http.mjs):
  GET /boards-api.greenhouse.io/v1/boards/<token>/jobs   Greenhouse jobs JSON (content=true shape)
  GET /api.lever.co/v0/postings/<slug>                   Lever postings JSON
  GET /jobs/<id>                                         a posting page (for jobs whose listing carries no description)
Boards come from selfhost_boards.json next to this file; "{origin}" in it becomes this server's own origin.
Catalog entries for them: {"company": "Acme Robotics", "provider": "greenhouse",
"api": "https://boards-api.greenhouse.io/v1/boards/acme/jobs"} and {"company": "Globex", "provider": "lever",
"api": "https://api.lever.co/v0/postings/globex"}.

  python3 tests/fixtures/board_server.py [--host 0.0.0.0] [--port 8765]
"""
import argparse
import html
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BOARDS = json.loads((Path(__file__).with_name("selfhost_boards.json")).read_text(encoding="utf-8"))
USER_AGENTS = set()  # every User-Agent seen, for tests
FLAKY = {"left": 0}  # /boards-api.greenhouse.io/v1/boards/flaky/jobs answers 503 this many times, then acme's jobs


class Handler(BaseHTTPRequestHandler):
    def _send(self, code, body, ctype="application/json"):
        origin = f"http://{self.headers.get('Host') or 'localhost'}"
        data = (body if isinstance(body, str) else json.dumps(body)).replace("{origin}", origin).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        USER_AGENTS.add(self.headers.get("User-Agent") or "")
        parts = [p for p in self.path.split("?")[0].split("/") if p]
        if parts == ["redirect"]:  # /redirect?to=<url>: a public page that bounces somewhere else
            from urllib.parse import parse_qs, urlsplit
            self.send_response(302)
            self.send_header("Location", parse_qs(urlsplit(self.path).query)["to"][0])
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if parts[:4] == ["boards-api.greenhouse.io", "v1", "boards", "blocked"]:  # a WAF that refuses non-browser clients
            return self._send(403, "<html><title>Access denied</title></html>", "text/html")
        if parts[:4] == ["boards-api.greenhouse.io", "v1", "boards", "flaky"] and FLAKY["left"] > 0:
            FLAKY["left"] -= 1
            return self._send(503, {"error": "busy"})
        if parts[:3] == ["boards-api.greenhouse.io", "v1", "boards"] and len(parts) == 5 and parts[4] == "jobs":
            jobs = BOARDS["greenhouse"].get("acme" if parts[3] == "flaky" else parts[3])
            if jobs is None:
                return self._send(404, {"status": 404, "error": "Job not found"})
            return self._send(200, {"jobs": jobs, "meta": {"total": len(jobs)}})
        if parts[:3] == ["api.lever.co", "v0", "postings"] and len(parts) == 4:
            jobs = BOARDS["lever"].get(parts[3])
            return self._send(200, jobs) if jobs is not None else self._send(404, {"ok": False, "error": "Document not found"})
        if len(parts) == 2 and parts[0] == "jobs":
            page = BOARDS.get("pages", {}).get(parts[1])
            if page:
                return self._send(200, f"<html><head><title>{html.escape(page['title'])}</title></head><body><main><article>"
                                       f"<h1>{html.escape(page['title'])}</h1>{page['html']}</article></main></body></html>", "text/html")
        return self._send(404, {"error": "not found"})

    def log_message(self, *args):  # quiet
        pass


def serve(host="127.0.0.1", port=0):
    """Starts the server on a thread; returns (server, origin). server.shutdown() stops it."""
    server = ThreadingHTTPServer((host, port), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://{host}:{server.server_address[1]}"


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    a = ap.parse_args()
    print(f"fixture boards on http://{a.host}:{a.port}", flush=True)
    ThreadingHTTPServer((a.host, a.port), Handler).serve_forever()
