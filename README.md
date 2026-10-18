<p align="center">
  <img src="web/public/favicon.svg" alt="CareerAgent Logo" width="64" height="64" />
</p>

<h1 align="center">CareerAgent</h1>

<p align="center">
  <strong>Automate the job hunt. Keep your privacy intact.</strong>
</p>

<p align="center">
  Open-source AI-powered career agent. Runs locally on your machine. Evaluates every job against your resume, compiles tailored LaTeX CVs, and tracks your pipeline — autonomously in the background.
</p>

<p align="center">
  <a href="https://careeragent.fyi"><strong>🌐 careeragent.fyi</strong></a>
  <br /><br />
  <a href="https://github.com/koteshrv/career-agent/stargazers"><img src="https://img.shields.io/github/stars/koteshrv/career-agent.svg?style=flat-square&color=orange" alt="GitHub Stars"></a>
  <a href="https://github.com/koteshrv/career-agent/network/members"><img src="https://img.shields.io/github/forks/koteshrv/career-agent.svg?style=flat-square&color=blue" alt="GitHub Forks"></a>
  <a href="https://opensource.org/licenses/MIT"><img src="https://img.shields.io/badge/License-MIT-yellow.svg?style=flat-square" alt="License: MIT"></a>
  <a href="https://www.docker.com/"><img src="https://img.shields.io/badge/Docker-Ready-2496ED.svg?style=flat-square&logo=docker" alt="Docker Ready"></a>
</p>

---

> **⚠️ Active Development (Beta):** APIs and database schemas may change between updates. Back up your `jobs.db` before pulling major updates.

---

## Why CareerAgent?

The average software engineer spends hours each week manually sifting through bloated job boards, copy-pasting job descriptions, and tweaking resumes. CareerAgent replaces that manual grind with a local, autonomous agent:

- **Direct ATS Discovery**: Connects directly to public job board endpoints for **1,645 curated companies** — India-heavy: GCCs, product companies, BFSI and IT services — across Greenhouse, Lever, Ashby, Workday, SmartRecruiters, SuccessFactors, Darwinbox and more, with zero browser overhead.
- **Two-Tier Content Retriever**: Uses fast HTTP retrieval for static pages with automatic fallback to headless Playwright for client-side Single Page Applications (SPAs).
- **Rubric-Guided Deep Evaluation**: Evaluates jobs against your unique resume and target roles across 5 dimensions (skills match, experience, compensation signals, remote policy, and red flags).
- **Tailored LaTeX CVs**: Automatically aligns your skills to the role and compiles pristine, ATS-compliant PDFs locally via `pdflatex`.
- **100% Private & Single-User**: All your personal data — resume, match scores, notes, and application pipeline — stays on your machine in a local SQLite database.

**No SaaS subscriptions. No cloud lock-in. No data selling. 100% free and open-source.**

---

## ✨ Features

| Feature | Description |
|---|---|
| 🔍 **Zero-Token ATS Discovery** | Direct API discovery across standard ATS platforms — Greenhouse, Lever, Ashby, Workday, SmartRecruiters and more — for 1,645 curated (India-heavy) companies. Your first sync covers a small curated set; pick more under **Portals** (presets: India GCCs, Product & startups, IT services, BFSI). Client-side SPAs (like TCS iBegin) are rendered on-demand via headless Playwright. |
| 🎯 **Agentic Deep Evaluation** | Rubric-guided LLM evaluation that analyzes job descriptions against your resume across 5 key dimensions: technical match, experience level, salary signals, culture, and red flags. Produces an objective 0–100 match score. |
| 📄 **Native LaTeX CV Compilation** | Tailors your base resume and compiles an ATS-friendly PDF with local `pdflatex`. A `.tex` base keeps its own preamble; a `.pdf`, `.md` or `.txt` base is rewritten into a bundled one-page LaTeX template. No cloud PDF converters or third-party tracking. |
| ✍️ **Tailored Application Answers** | Drafts customized answers to open-ended job portal questions (*"Why this role?", "Describe a relevant project"*). Keeps the final review and submission in your hands. |
| 🌐 **Zero-Token Crowdsourced Pool** | Instead of burning your own AI tokens on thousands of raw, noisy job descriptions, the shared network (`api.careeragent.fyi`) pools pre-extracted keywords and clean metadata from other nodes so you can filter roles with **0 AI tokens**. Only public listings and anonymous scraper telemetry are exchanged — **strictly zero PII**. |
| 🛡️ **Single-User Local Privacy** | Runs as a dedicated single-user local application. Your resume, notes, pipeline stages, and credentials are saved in your local SQLite database (`.data/jobs.db`). |
| 🤖 **Bring Your Own AI** | Pick one provider: Google Gemini or Cerebras Cloud (API key), a local Ollama server, or a local coding CLI on your PATH (`claude`, `gemini`, `codex`, `agy`, `copilot`, `opencode`, `qwen`, `grok`, `kimi`). Everything — scoring, resume intake, generation — runs on the one you chose; nothing silently falls back to another. |
| 🧩 **Companion Chrome Extension** | 1-click save from job boards and platforms that block server-side access (LinkedIn, Naukri, Indeed) directly into your local pipeline. |

---

## 🚀 Getting Started

### Requirements
- **Docker** (Desktop or Engine) — or local Python 3.11+ / Node.js 18+ for manual development.
- An AI provider of your choice (one of):
  - An API key for Google Gemini (free tier works) or Cerebras Cloud.
  - A local Ollama server (default `http://localhost:11434`) with a pulled model.
  - A local AI CLI on your PATH (`claude`, `gemini`, `codex`, `agy`, ...).

---

### Run with Docker (60 Seconds)

```bash
# 1. Download the compose file
curl -O https://raw.githubusercontent.com/koteshrv/career-agent/main/docker-compose.yml

# 2. Start CareerAgent
docker compose up -d
```

Visit **[http://localhost:8000](http://localhost:8000)** to open your dashboard — the backend
serves the web UI and the API from one origin:
- Sign in (default login `admin` / `admin` — change it, see below).
- Choose your AI provider first (**Settings → Resume & AI**); the resume intake runs on it.
- Upload your resume: `.pdf`, `.tex`, `.txt` or `.md`.

Your jobs, resume, and settings are stored locally in a SQLite database via Docker volumes.

### Login & bootstrap config

Login credentials (and the token secret, DB URL and log level) live in a small JSON file, not
in the Settings UI:

- **Docker:** `./backend-config.json` next to `docker-compose.yml`, mounted at `/app/data/config.json`.
- **Manual setup:** `backend/core/config.json`.

Start from `backend/core/config.example.json`, set `app_username` / `app_password` (and
optionally `auth_secret`), then restart the backend. With no file — or no credentials in it —
the login is `admin` / `admin`, so change it before exposing the app beyond localhost.

---

### Browser extension

Use the unified **CareerAgent extension** ([career-agent-extension](https://github.com/koteshrv/career-agent-extension)):
free, no API keys. In its Settings choose **Connect to → My self-hosted CareerAgent**, enter this backend's address
(e.g. `http://localhost:8000`) and your login. It then:

- adds a **Queue** button on LinkedIn and Naukri job pages that sends the posting to `/api/jobs/extension/batch`;
- autofills Greenhouse, Lever, Ashby and Workday forms, with AI field mapping and answer drafts from
  `/api/ai/autofill-map` and `/api/ai/draft-answer`, which run on the AI provider configured here and are grounded in
  your uploaded resume and knowledge base.

> **Deprecated:** the vanilla extension in `chrome-extension/` is superseded by the unified extension and kept only
> for existing installs. It still works (Load unpacked → `chrome-extension/`) but gets no new features.

---

### Manual Setup (Development)

```bash
# 1. Clone the repository
git clone https://github.com/koteshrv/career-agent.git
cd career-agent

# 2. Backend setup
python3 -m venv venv && source venv/bin/activate
pip install -r requirements.txt -r requirements-dev.txt

# 3. Provider layer & Playwright setup
cd sources && npm install && npx playwright install chromium && cd ..

# 4. Web UI setup
cd web && npm install && cd ..

# 5. Launch CareerAgent
./scripts/run.sh
```

**Prerequisites for manual development:** Python 3.11+, Node.js 18+, `pdflatex` (TexLive/MiKTeX for LaTeX PDF compilation).

---

## 🏗 Architecture

```mermaid
flowchart TD
    subgraph ClientLayer["User Interface Layer"]
        UI["Web UI (web/)<br/>served by the backend"]
        Ext["Chrome Extension<br/>(LinkedIn / Naukri / Indeed)"]
    end

    subgraph BackendLayer["Local Backend & Engine (Port 8000)"]
        API["FastAPI Application"]
        Retriever["2-Tier Content Retriever<br/>(Fast HTTP + Playwright Fallback)"]
        Compiler["Native LaTeX Compiler<br/>(Local pdflatex)"]
        DB[("Local SQLite Database<br/>.data/jobs.db")]
    end

    subgraph AILayer["AI Engine (User's Choice)"]
        LocalCLI["Local AI CLI<br/>(Claude Code / Gemini / agy)"]
        CloudAI["Cloud & Local LLMs<br/>(Cerebras / Gemini / Ollama)"]
    end

    subgraph NetworkLayer["Optional Crowdsourced Network"]
        CentralAPI["Central Community API<br/>(api.careeragent.fyi)"]
        JobPool[("Anonymous Job Pool")]
    end

    UI <--> API
    Ext -->|Batch Ingest| API
    API <--> DB
    API --> Retriever
    API --> Compiler

    API --> LocalCLI
    API --> CloudAI

    API -.->|Opt-In Public Job Sync| CentralAPI
    CentralAPI <--> JobPool
```

---

## ❓ Frequently Asked Questions

**Does CareerAgent auto-apply to jobs for me?**  
No. Mass auto-applying with generic resumes damages your candidate profile and triggers ATS spam filters. CareerAgent prepares every application with precision — tailored resume, custom cover letter, and pre-filled answers — right up to the submit button so you always remain in full control.

**Is CareerAgent multi-tenant or single-user?**  
CareerAgent is built strictly as a **single-user, local application**. There are no user IDs, no multi-tenant isolation layers, and no cloud accounts required. You run your own instance on your machine.

**Where does my data live?**  
All your personal data — resume text, target role preferences, application history, notes, and scores — lives in your local SQLite database (`.data/jobs.db`). Nothing leaves your machine except the API call to your chosen AI model for scoring and tailoring.

**What data is sent to the Crowdsource Network?**  
Participation in the crowdsourced network is **completely optional and opt-in**: sharing is off on a new install and nothing is pushed until you turn on *Crowdsourced sharing* in Settings **and** add a CareerAgent cloud token. Installs created before this change keep whatever value they had stored; a missing/empty value now counts as off. If enabled:
- ✅ **Shared**: Public job postings (title, company, URL, location, description, extracted keywords) and anonymous scraper/portal telemetry (health, latency, error status) — **strictly zero Personally Identifiable Information (PII)**.
- ❌ **Never Shared (Zero PII)**: Your resume, personal identity, match scores, notes, target preferences, or application history. Nothing personal ever leaves your machine.

**Can I run it completely offline or air-gapped?**  
Yes. With local Ollama models or local CLIs and LaTeX installed, CareerAgent runs 100% offline without communicating with any external cloud service.

---

## 🤝 Contributing

Contributions are welcome! Feel free to open issues or submit pull requests.

---

## 📄 License

[MIT License](https://opensource.org/licenses/MIT) — free and open source forever.