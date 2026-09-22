# Plain Python base — job-listing pulling is zero-token HTTP now
# (sources/providers/), no browser needed for that. Node is
# required at runtime for that layer's .mjs modules; Chromium (via
# Playwright, npm-side) is for features that need real rendering: JS-only
# SPA JD pages, and automated apply-form-fill — not for ATS-listing scraping itself.
FROM python:3.13-slim

WORKDIR /app

# Prevent tzdata from prompting for geographic area and hanging the build
ENV DEBIAN_FRONTEND=noninteractive

# Node.js (for sources/*.mjs) + LaTeX (for resume PDF generation)
RUN apt-get update && apt-get install -y nodejs npm texlive-latex-base texlive-fonts-recommended texlive-latex-extra texlive-fonts-extra && rm -rf /var/lib/apt/lists/*

# Copy requirements and install
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Create necessary directories
RUN mkdir -p /app/backend

# Copy backend source
COPY backend/ ./backend/
COPY providers.json keywords.json ./
COPY sources/ ./sources/

# Playwright + Chromium for sources/ (npm-side).
# --with-deps pulls the OS-level libraries Chromium needs on this base image.
RUN cd sources && npm install --omit=dev && npx playwright install --with-deps chromium

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD python3 -c "import urllib.request; urllib.request.urlopen('http://localhost:8000/healthz', timeout=3)" || exit 1

CMD ["python3", "-m", "uvicorn", "backend.main:app", "--host", "0.0.0.0", "--port", "8000"]
