# Multi-arch (ARM64 / RPi 5 + AMD64) Lightweight Genesis Seeder Container
FROM python:3.12-slim-bookworm

ENV PYTHONUNBUFFERED=1 \
    DEBIAN_FRONTEND=noninteractive \
    NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    CHROMIUM_PATH=/usr/bin/chromium

WORKDIR /app

# Install system utilities, Node.js 20 LTS, and Chromium with full runtime libraries
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ca-certificates \
    gnupg \
    chromium \
    chromium-driver \
    fonts-liberation \
    libasound2 \
    libatk-bridge2.0-0 \
    libatk1.0-0 \
    libc6 \
    libcairo2 \
    libcups2 \
    libdbus-1-3 \
    libexpat1 \
    libfontconfig1 \
    libgbm1 \
    libgcc1 \
    libglib2.0-0 \
    libgtk-3-0 \
    libnspr4 \
    libnss3 \
    libpango-1.0-0 \
    libpangocairo-1.0-0 \
    libstdc++6 \
    libx11-6 \
    libx11-xcb1 \
    libxcb1 \
    libxcomposite1 \
    libxcursor1 \
    libxdamage1 \
    libxext6 \
    libxfixes3 \
    libxi6 \
    libxrandr2 \
    libxrender1 \
    libxss1 \
    libxtst6 \
    xdg-utils \
    && curl -fsSL https://deb.nodesource.com/setup_20.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && npm install -g @anthropic-ai/claude-code \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# Create unprivileged user for PoLP execution
RUN groupadd -g 1000 seeder && useradd -u 1000 -g seeder -m -s /bin/bash seeder

# Install Python requirements
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Install Node dependencies for sources/ (playwright, js-yaml)
COPY sources/package*.json ./sources/
RUN cd sources && npm install --omit=dev

# Copy application files
COPY providers.json .
COPY sources/ ./sources/
COPY fetcher/ ./fetcher/
COPY extractor/ ./extractor/
COPY database/ ./database/
COPY scripts/ ./scripts/
COPY runner.py .

# Prepare data storage directories and set ownership to unprivileged user
RUN mkdir -p /app/.data /ms-playwright /home/seeder/.cache \
    && chown -R seeder:seeder /app /ms-playwright /home/seeder

USER seeder

ENTRYPOINT ["python3", "runner.py"]
CMD ["--concurrency", "4"]
CMD ["--concurrency", "20"]
