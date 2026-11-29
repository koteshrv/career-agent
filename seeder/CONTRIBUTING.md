# Contributing

Thanks for helping. The most useful thing you can do is make a job board work: add a company whose board we do not
crawl yet, fix a provider adapter that broke, or teach the description fetcher a new site. Every self-hosted
CareerAgent and the hosted careeragent.fyi run this same code, so one fix reaches everyone.

Contributions are under the [AGPL-3.0](LICENSE), like the rest of the repository.

- [Ground rules](#ground-rules)
- [Set up](#set-up)
- [1. Add a board (no code)](#1-add-a-board-no-code)
- [2. Fix or add a provider adapter](#2-fix-or-add-a-provider-adapter)
- [3. Fix a job-description site (JD rules)](#3-fix-a-job-description-site-jd-rules)
- [Source indexing policy](#source-indexing-policy)
- [Pull request checklist](#pull-request-checklist)

## Ground rules

These are not style preferences; a pull request that breaks one is closed.

- **Public, no-auth sources only.** Read what any visitor's browser can read without signing in. Never log in, never use
  credentials, cookies or API keys that are not published for anonymous use, never solve or bypass a CAPTCHA.
- **Be polite.** One listing request at a time per board, the shared timeouts and retry helpers, a hard page ceiling, and
  no tight loops. The crawler adds a per-host delay on top (`config/host_limits.json` can only slow a host down).
- **No stealth.** No fingerprint-evasion plugins or rotating identities in new code. A board that only answers a real
  browser is a `"transport": "browser"` entry, and the self-host image simply skips it.
- **Tests run offline.** A test never touches the network: save a real response as a fixture (personal and contact data
  removed) and parse that.
- **Never store junk as a description.** Everything goes through `fetcher/jd_quality.assess`; do not loosen it to make a
  site pass. Fix the extraction instead.
- **Do not change the job fingerprint** (`fetcher/fingerprint.py`, `tests/fingerprint-vectors.json`); three repositories
  share it.

## Set up

```bash
python3 -m venv venv && venv/bin/pip install -r requirements.txt pytest pytest-asyncio
(cd sources && PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci)                 # Node 20+
node --test tests/providers/*.test.mjs tests/detail/*.test.mjs tests/*.test.mjs   # ~1,100 provider and detail tests
venv/bin/python -m pytest -q tests                                        # ~530 Python tests, a few minutes
```

A handful of tests are known to fail on `main` (listed in [AGENTS.md](AGENTS.md#tests)); your change must not add to them.

Try any board by hand: the bridge prints the listing as JSON, exactly what the crawler gets.

```bash
node sources/bridge.mjs '{"company": "Acme", "provider": "lever", "api": "https://api.lever.co/v0/postings/acme"}' | python3 -m json.tool | head -40
```

## 1. Add a board (no code)

Most companies sit on an ATS we already support (236 adapters: Greenhouse, Lever, Ashby, Workday, SmartRecruiters,
Darwinbox, Keka, Zoho Recruit, Oracle Cloud, SuccessFactors, Phenom, ...). Then a board is one entry in
[`providers.json`](providers.json):

```json
{"company": "Acme Robotics", "provider": "greenhouse", "careers_url": "https://job-boards.greenhouse.io/acmerobotics",
 "domain": "enterprise-saas"}
```

| key | |
| :--- | :--- |
| `company` | the employer's usual name. **One entry per company**: jobs are tracked per board, and two entries with one name close each other's jobs. |
| `provider` | the adapter id (`sources/providers/<id>.mjs`). Leave it out only when the URL is unambiguous (detect() claims it). |
| `careers_url` / `api` | the public board page, and the JSON endpoint when the adapter takes one. Each adapter's header comment says which. |
| `domain` | the sector, which decides the self-host presets (`config/presets.json`): `enterprise-saas`, `startup`, `big-tech`, `it-services`, `banking-finance`, `fintech-payments`, `ecommerce-retail`, `manufacturing`, `healthcare`, `government`, `remote-job-board`, ... Reuse an existing value. |
| `country_code` | ISO code when the whole board is one country (government boards). |
| adapter keys | some adapters need more (`workday: {...}`, `phenom: {...}`, `zwayam_domain`, ...): copy a neighbouring entry of the same provider. |
| `transport` | `"browser"` only when the listing answers nothing but a real browser. |

Check it with the bridge command above: real titles, URLs that open the posting, locations, and (for most ATSes) a
description. Then open the pull request; nothing else is needed. A board our existing adapter cannot read is a bug in
that adapter: see the next section.

## 2. Fix or add a provider adapter

Adapters live in [`sources/providers/`](sources/providers/), one file per source, loaded automatically. The module
contract (`{id, detect?, fetch}` returning `Job[]` with `title`, `url`, `company`, `location`, and when the source has
them `description`, `postedAt`, `employer`), the mandatory guards and the test requirements are in
[`sources/providers/ADDING_A_PROVIDER.md`](sources/providers/ADDING_A_PROVIDER.md) sections 1 to 4: read them before you
write code. That guide came from the upstream career-ops project; where it mentions `scan.mjs`, `portals.yml`,
`test-all.mjs`, `SUPPORTED_JOB_BOARDS.md` or `portals.example.yml`, read `sources/bridge.mjs`, `providers.json`, the
`node --test` command above, and this file's checklist instead.

The short version:

1. **Find the real endpoint.** Open the careers page with the browser's network tab and look for the JSON the page itself
   calls (`/api/jobs`, `postings`, `search`, `__NEXT_DATA__`, `phApp.ddo`). A documented public API beats a page scrape;
   a page scrape beats a browser.
2. **Copy the closest adapter** (table in section 4 of the guide: `greenhouse.mjs` for a plain JSON API, `workday.mjs`
   for pagination, `icims.mjs` for HTML, `join.mjs` for JSON inside HTML).
3. **Guard every request.** HTTPS only, the host checked against an allowlist before the call, `redirect: 'error'` on
   every request, `ctx.fetchJson` / `ctx.fetchText` (the shared timeout, User-Agent and private-address guard), a hard
   `DEFAULT_MAX_PAGES`. Set `complete: true` only when one response really is the whole board.
4. **Fail loud, not empty.** A broken response throws with a clear message; only a genuinely empty board returns `[]`.
   A failed listing never closes jobs; an empty one that keeps coming back does (the hosted pipeline closes a board's
   jobs after two weeks of empty listings), so never turn an error into `[]`.
5. **Test it offline:** `tests/providers/<id>.test.mjs` with the saved response under `tests/fixtures/` (fictional
   company names in the values that reach the call). Cover `id`, `detect()` on good and hostile URLs, the normalised
   jobs, `redirect: 'error'`, the allowlist throwing before any fetch, the empty body and the malformed body.
6. **Run the board live once** with the bridge command, then the whole node suite.

Fixing an adapter is the same loop: save the response that broke it as a new fixture, write the failing test, fix.

## 3. Fix a job-description site (JD rules)

When a listing has no description, the crawler opens the posting: first a platform detail rule
(`config/jd_rules/<id>.json`, 25 today), then plain HTTP with JSON-LD. A rule is configuration, not code: URL match,
request steps, where the text sits, what "closed" looks like, and a canary job. The format and the loop (save a
response under `tests/fixtures/detail/`, edit the rule, `python -m scripts.validate_rules`,
`node sources/fetch-detail.mjs --fixtures`, `python -m scripts.jd_canary --offline --provider <id>`) are in the README
section [JD rules: adding or fixing a site](README.md#-jd-rules-adding-or-fixing-a-site). Page chrome, cookie banners and
"similar jobs" blocks are cut by `config/jd_cleaning.json`; the quality gate's thresholds are `config/jd_quality.json`.

## Source indexing policy

A **single-company ATS adapter** (one employer's own postings) always qualifies. A **job board, aggregator or talent
network** qualifies when:

- its listings are real, employer-attributed postings a candidate can read and apply to for free, without registering;
- the adapter reads that one source (a meta-aggregator that republishes other boards is not indexed: we read the
  originals);
- it traverses the whole inventory, not a promoted or default-filtered view;
- its terms or robots rules do not forbid automated reading of the listing pages we use.

When a source is borderline, open an issue describing it before you write the adapter.

## Pull request checklist

- [ ] The ground rules above hold.
- [ ] A new board: one `providers.json` entry, checked with the bridge, no duplicate company name.
- [ ] A new or changed adapter: its test file covers section 3 of ADDING_A_PROVIDER.md; fixtures are saved responses
      with personal data removed; the node suite passes (apart from the known failures).
- [ ] A changed JD rule: `python -m scripts.validate_rules` passes and its offline canary parses.
- [ ] Python changes: `venv/bin/python -m pytest -q tests` passes; self-host changes also pass `tests/test_selfhost.py`
      against a throwaway Postgres (`TEST_DATABASE_URL`, see the README).
- [ ] Behaviour, flags, env vars or counts changed: README.md / AGENTS.md / the `docs/` page updated in the same commit.

Security problems go to [SECURITY.md](SECURITY.md), not to a public issue.
