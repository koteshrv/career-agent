# Security policy

## Reporting a vulnerability

Report it privately: **[Security → Report a vulnerability](https://github.com/koteshrv/career-agent/security/advisories/new)**
on this repository. Please do not open a public issue or discussion. Expect an answer within 7 days; fixes ship in the
next release and are credited in the advisory unless you prefer otherwise.

## Scope

This repository holds every part of CareerAgent: the api, web app, crawler, Chrome extension, CLI bridge, compose file
and scripts, and the hosted service at careeragent.fyi runs the same code.

In scope: anything that lets someone other than the person running the install read or change its data, reach the api
or the CLI bridge from another machine or a web page, run code through a job posting (prompt injection into a CLI with
tools), or leak AI keys, tokens or resumes; and, on careeragent.fyi, access to another user's account or data.

Out of scope: an install deliberately exposed beyond localhost without `SELFHOST_PASSWORD`, attacks that need code
already running as your user, denial of service by volume, and reports from automated scanners without a working impact.

## Supported versions

The latest release ([releases](https://github.com/koteshrv/career-agent/releases)). Threat notes:
[Security](docs/self-hosting/security.md) and [docs/BRIDGE_SECURITY.md](docs/BRIDGE_SECURITY.md).
