# Privacy (self-hosted CareerAgent)

A self-hosted CareerAgent keeps your data on your computer: your resume, profile, pipeline, drafts and AI keys live in
the `postgres` and `data` Docker volumes, and nobody else can reach the app (it listens on `127.0.0.1` only).

What leaves your computer:

- **The crawler's requests** to the job boards you picked (public career pages and ATS APIs), from your own IP.
- **Your AI provider's API calls**, with the job and resume text each request needs, only to the provider you
  configured (or to nothing, with no AI or a local model).
- **The daily board catalog refresh** from this repository (`CATALOG_URL`; set it empty to turn it off).
- **One anonymous request a week** to `api.careeragent.fyi` with an install id, version, AI kind, board, job and run
  counts. Nothing about your jobs, resume, AI key or searches. `TELEMETRY=off` in `.env` stops it.
- **The browser extension's anonymous stats**, while its *Share anonymous stats* switch is on (the default): the
  postings you save or apply to and companies you open. Turn it off in the extension's Settings.

Details, field by field: [Telemetry](docs/self-hosting/telemetry.md) ([careeragent.fyi/docs/telemetry](https://careeragent.fyi/docs/telemetry)). The hosted service at careeragent.fyi has its own
privacy policy: <https://careeragent.fyi/privacy>.
