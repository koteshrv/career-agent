# Security policy

## Reporting a vulnerability

Please report security problems privately, not in a public issue.

- Use GitHub's private vulnerability reporting on this repository (Security tab, "Report a vulnerability"), or
- open a minimal issue at https://github.com/koteshrv/career-agent/issues asking for a private contact, without details.

Include what you found, how to reproduce it, and the version or commit. You will get an acknowledgement within a few days. Please give us reasonable time to fix a problem before you disclose it.

## Scope

This repository is the web app: the hosted site's front end and the self-hosted build (`VITE_APP_MODE=selfhosted`, image `ghcr.io/koteshrv/career-agent-web:selfhost-<version>`). In scope: XSS, content-security-policy bypasses, leaks of tokens or user data from the client, and unsafe handling of imported files or links.

Server-side issues belong to the API and the self-host stack, reported the same way at https://github.com/koteshrv/career-agent.

## Self-hosting notes

- The self-hosted web container holds no secrets. Your AI key and the extension token live on the API container; the web app only shows a token you copy into the extension.
- Put the stack behind HTTPS and set a password (the Unlock screen appears when the API has one) before exposing it beyond localhost.
- The image runs as a non-root user on port 8080 and sends a content security policy with no third-party origins.
