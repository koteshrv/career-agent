# Two images from this file:
#   (default, last stage)  the hosted pipeline's seeder: Node + Chromium, runs behind the VPN.  docker build .
#   --target selfhost      the crawler of a self-hosted CareerAgent (selfhost_runner.py): no VPN, no browser, no AI,
#                          non-root.  docker build --target selfhost -t ghcr.io/koteshrv/career-agent-seeder:selfhost .
# BuildKit builds only the stages the chosen target needs.

# ---- selfhost ---------------------------------------------------------------------------------------------------
FROM node:24-bookworm-slim AS selfhost-node
WORKDIR /app/sources
COPY sources/package*.json ./
# The browser stack (Playwright, playwright-extra and its stealth plugin) is left out: this image never drives a browser.
RUN npm pkg delete dependencies.playwright dependencies.playwright-extra dependencies.puppeteer-extra-plugin-stealth \
    && npm install --omit=dev --ignore-scripts --no-audit --no-fund \
    && npm cache clean --force

FROM python:3.12-slim-bookworm AS selfhost
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 CRAWLER_MODE=selfhost
WORKDIR /app
# poppler-utils: pdftotext, for the government boards that publish notices as PDFs.
RUN apt-get update && apt-get install -y --no-install-recommends poppler-utils \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd -g 1000 crawler && useradd -u 1000 -g crawler -M -d /app -s /usr/sbin/nologin crawler
COPY --from=selfhost-node /usr/local/bin/node /usr/local/bin/node
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY providers.json providers-enumerated.json ./
COPY sources/ ./sources/
COPY --from=selfhost-node /app/sources/node_modules ./sources/node_modules
COPY fetcher/ ./fetcher/
COPY extractor/ ./extractor/
COPY database/ ./database/
COPY config/ ./config/
COPY scripts/freshness.py ./scripts/
COPY runner.py selfhost_runner.py ./
RUN rm sources/fetch-playwright.mjs sources/browser-service.mjs \
    && mkdir -p /app/.data && chown crawler:crawler /app/.data
USER crawler
ENTRYPOINT ["python3", "selfhost_runner.py"]

# ---- seeder (hosted pipeline) -------------------------------------------------------------------------------------
# Multi-arch (ARM64 / RPi 5 + AMD64) Lightweight Genesis Seeder Container
FROM python:3.12-slim-bookworm

ENV PYTHONUNBUFFERED=1 \
    DEBIAN_FRONTEND=noninteractive \
    NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

WORKDIR /app

# Install system utilities, Node.js 20 LTS
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ca-certificates \
    gnupg \
    poppler-utils \
    xvfb \
    && curl -fsSL https://deb.nodesource.com/setup_20.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# Install Python requirements
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Install Node dependencies and Playwright Chromium with its system dependencies
COPY sources/package*.json ./sources/
RUN cd sources && npm install --omit=dev \
    && npx playwright install chromium \
    && npx playwright install-deps chromium \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# Create unprivileged user for PoLP execution
RUN groupadd -g 1000 seeder && useradd -u 1000 -g seeder -m -s /bin/bash seeder

# Copy application files
COPY providers*.json ./
COPY sources/ ./sources/
COPY fetcher/ ./fetcher/
COPY extractor/ ./extractor/
COPY database/ ./database/
COPY scripts/ ./scripts/
COPY config/ ./config/
COPY runner.py .

# Prepare data storage directories and set ownership to unprivileged user
RUN mkdir -p /app/.data /ms-playwright /home/seeder/.cache \
    && chown -R seeder:seeder /app /ms-playwright /home/seeder

USER seeder

ENTRYPOINT ["python3", "runner.py"]
CMD ["--concurrency", "20"]
