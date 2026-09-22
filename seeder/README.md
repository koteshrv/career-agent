# CareerAgent Genesis Seeder (User 0)

Autonomous, rate-limited, multi-worker job discovery and extraction engine for CareerAgent. Designed to run 24/7 on a Raspberry Pi 5 (ARM64) routed through a ProtonVPN WireGuard sidecar.

---

## 🌟 Key Features

1. **Unfiltered Multi-ATS Discovery**: Connects to 127+ employer career targets (Lever, Greenhouse, SmartRecruiters, Workday, TCS, Infosys, Tech Mahindra, etc.) pulling all active postings.
2. **2-Tier Content Retriever**:
   - **Tier 1 (Fast HTTP)**: Fetches static job postings in < 150ms.
   - **Tier 2 (Playwright Fallback)**: Automatically launches headless Chromium for client-side SPAs (e.g. TCS iBegin, Oracle Cloud) to render dynamic DOM and extract hydrated descriptions.
3. **Local CLI Structured Extraction**: Uses local AI CLI (`claude -p` / `agy -p`) to extract structured metadata matching the OpenAPI specification (`yoe_min`, `yoe_max`, `seniority`, `tech_stack`, `required_skills`, `remote_policy`, `salary_min`, `salary_max`, `currency`).
4. **Concurrent Worker Queue & Domain Rate Limiter**:
   - Runs **4–6 concurrent workers** across jobs.
   - Enforces a strict per-domain token bucket delay (e.g. 1.0s cooldown) so no individual employer domain is hammered, preventing Cloudflare or WAF rate-limit blocks.
5. **ProtonVPN WireGuard Container Sidecar**:
   - Outbound traffic is bound directly to a `gluetun` ProtonVPN container (`network_mode: "service:vpn"`).
   - Built-in killswitch prevents any traffic leaks if the VPN drops.

---

## 🚀 Quickstart (Local Python / Dev Mode)

### 1. Install Dependencies
```bash
# Python dependencies
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt

# Node dependencies (for ATS bridge and Playwright)
cd sources && npm install && npx playwright install chromium && cd ..
```

### 2. Run Locally
```bash
# Test 5 jobs on a single company (e.g. Meesho) with 2 workers, without pushing to central API:
python3 runner.py --company "Meesho" --max-jobs 5 --concurrency 2 --no-push

# Test enterprise SPA portal (TCS):
python3 runner.py --company "TCS" --max-jobs 2 --concurrency 2 --no-push

# Run full discovery sweep across all companies with 4 workers:
python3 runner.py --concurrency 4
```

---

## 🐳 Docker Deployment on Raspberry Pi 5 (ProtonVPN Sidecar)

### 1. Setup Environment
```bash
cp .env.example .env
```
Edit `.env` with your ProtonVPN WireGuard private key:
```ini
PROTONVPN_PRIVATE_KEY=your_wireguard_private_key_here
PROTONVPN_COUNTRY=Netherlands
SEEDER_CONCURRENCY=4
SEEDER_DOMAIN_DELAY=1.0
```

### 2. Start the Stack
```bash
docker compose up -d
```

To view live extraction logs:
```bash
docker compose logs -f seeder
```

To verify egress IP is masked by ProtonVPN:
```bash
docker compose exec vpn wget -qO- https://ipinfo.io
```

---

## ⚙️ Command-Line Arguments

| Flag | Default | Description |
| :--- | :--- | :--- |
| `--company <Name>` | `None` | Filter sweep to a single target company (e.g. `Meesho`, `TCS`). |
| `--limit <N>` | `None` | Limit number of companies to scrape from `providers.json`. |
| `--max-jobs <N>` | `None` | Limit total unindexed jobs to process in this run. |
| `--concurrency <N>`| `4` | Number of concurrent async workers (tested 2–6 on RPi 5). |
| `--domain-delay <S>`| `1.0` | Minimum delay in seconds between requests to the same domain. |
| `--cli <Name>` | `claude`| Preferred local CLI (`claude` or `agy`). |
| `--no-push` | `False` | Saves to local SQLite database only (`.data/seeder.db`), skips remote API. |
| `--api-url <URL>` | `https://api.careeragent.fyi` | Central crowdsourced API endpoint. |
| `--db-path <Path>`| `.data/seeder.db` | Local SQLite database file path. |

