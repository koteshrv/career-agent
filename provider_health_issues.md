# Provider Health Issues — Manual Fix Tracker
# DO NOT COMMIT — temp tracking file
# Last updated: 2026-09-20

---

## ✅ FIXED (code change — portals.py health check)

**Root cause:** Health check passed `url` field to bridge.mjs, but detect() functions
look for `careers_url`. The scraper (universal_api.py) already normalised this correctly
on line 74 — the health check didn't. Fixed in `backend/routers/portals.py` line ~155:
  `if not payload.get("careers_url") and payload.get("url"): payload["careers_url"] = payload["url"]`

**Affected (64 companies) — will auto-fix on next health check run:**
Deepgram, ElevenLabs, Vapi, Bland AI, Sierra, Decagon, Lindy, Ada, Attio,
Tinybird, Clarity AI, Travelperk, Aleph Alpha, DeepL, Sanctuary AI, Semios,
Lakera, Cradle, Hugging Face, Photoroom, Pigment, Diabolocom, Synthesia,
Faculty, Causaly, Lovable, Legora, Spotify, Bolt, Mollie, Hotjar, Toggl, Doist,
Corti, Pleo, Perplexity, Clay Labs, WorkOS, Supabase, Resend, Clerk, Inngest,
Mistral AI, Palantir, Qonto, Forto, Nortal, DeepSeek, ByteDance, Amazon,
Visa, Cohere, LangChain, Pinecone, n8n, Zapier, Klue, Glacis AI, Anthropic,
JP Morgan Chase, Hugging Face, Semios, Airtable (and more)

---

## 🔴 NEEDS MANUAL FIX — ATS board moved (HTTP 404)

These companies migrated away from their old ATS. Need to find new board URLs.

| Company | Dead URL | Action needed |
|---|---|---|
| **Atlassian** | `api.lever.co/v0/postings/atlassian` | Find new ATS (likely Workday now) |
| **Figma** | `api.lever.co/v0/postings/figma` | Find new ATS (acquired by Adobe, may have changed) |
| **Notion** | `api.lever.co/v0/postings/notionhq` | Find new ATS (likely Ashby now) |
| **PhonePe** | `boards-api.greenhouse.io/v1/boards/phonepe/jobs` | Find new ATS |
| **Snowflake** | `boards-api.greenhouse.io/v1/boards/snowflakecomputing/jobs` | Find new ATS (likely Workday now) |
| **Runway** | `boards-api.greenhouse.io/v1/boards/runwayml/jobs` | Find new ATS |
| **RunPod** | `boards-api.greenhouse.io/v1/boards/runpod/jobs` | Find new ATS |
| **Temporal** | `boards-api.greenhouse.io/v1/boards/temporal/jobs` | Find new ATS |
| **Templafy** | `boards-api.greenhouse.io/v1/boards/templafy/jobs` | Find new ATS |
| **Black Forest Labs** | `boards-api.greenhouse.io/v1/boards/blackforestlabs/jobs` | Find new ATS |

---

## 🔴 NEEDS MANUAL FIX — Provider config issues

| Company | Error | Action needed |
|---|---|---|
| **Retool** | `gem: cannot derive board id for Retool` | Check `gem.mjs` detect logic — `jobs.gem.com/retool` URL format may have changed |
| **Allianz** | `phenom: cannot resolve origin for Allianz` | Check `phenom.mjs` — `careers.allianz.com` may need explicit `phenom.origin` config |

---

## 🔴 NEEDS MANUAL FIX — Timeouts (SuccessFactors too slow)

| Company | Error | Action needed |
|---|---|---|
| **HCLTech** | Timed out after 300s | SuccessFactors scraper slow — increase timeout or investigate `careers.hcltech.com` |
| **Wipro** | Timed out after 300s | SuccessFactors scraper slow — try `careers.wipro.com` differently |
| **Persistent Systems** | `This operation was aborted` | Zwayam scraper crashes — check `apipersistent.zwayam.com` endpoint |

---

## Summary

| Category | Count | Status |
|---|---|---|
| No provider found (url vs careers_url) | 64 | ✅ Fixed in code |
| ATS board 404 | 10 | 🔴 Needs manual research |
| Provider config broken | 2 | 🔴 Needs manual investigation |
| Timeout / abort | 3 | 🔴 Needs manual investigation |
| **LIVE** | 53 | ✅ |
| **Total** | 132 | |

