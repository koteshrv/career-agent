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
