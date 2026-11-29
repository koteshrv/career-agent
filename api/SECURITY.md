# Security policy

## Reporting a vulnerability

Please report security problems privately, not in a public issue: use GitHub's private vulnerability reporting on this
repository (Security tab, "Report a vulnerability"). Include what you found, how to reproduce it, and the version or
commit. You will get an acknowledgement within a few days; please allow reasonable time for a fix before disclosure.

## Scope

This repository is the API: the hosted service (`api.careeragent.fyi`) and the self-host image (`SELFHOST=1`,
[docs/SELFHOST.md](docs/SELFHOST.md)). In scope: authentication and session handling, the self-host Host/Origin/token
guards, access to another user's data, SSRF (logos, AI base URLs), injection, rate-limit bypasses, and leaks of
secrets, prompts, resumes or IP addresses into logs or storage.

## Self-hosting notes

- The API container holds the secrets: `/data/secret` (encrypts stored AI keys and files, keys the IP hashes) and
  `/data/token` (the extension/script bearer token). Back up `/data` with the database, and keep both private.
- By default only `localhost` / `127.0.0.1` Host headers are served (DNS-rebinding guard). Exposing the stack beyond
  loopback means adding the name to `ALLOWED_HOSTS`, which refuses to boot without `SELFHOST_PASSWORD`; put it behind
  HTTPS too.
- The image runs as the unprivileged `node` user. The LaTeX sandbox of the hosted setup is not part of self-host.
