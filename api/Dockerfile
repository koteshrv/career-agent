# --- Build stage: full devDependencies, compiles TypeScript ---
FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
ARG GIT_COMMIT_HASH
ENV GIT_COMMIT_HASH=${GIT_COMMIT_HASH}
RUN npm run build

# --- Runtime stage: production deps only, compiled output only, non-root ---
FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev
# Typst typesets tailored resumes (POST /v1/resume/render, src/saas/resume.ts): one static musl binary with its
# fonts built in. Pinned release, checksum-verified, for the platform being built (amd64, or arm64 for ARM boards).
# A version bump updates both checksums (GitHub lists them as each asset's digest).
ARG TARGETARCH
RUN set -eu; \
    case "${TARGETARCH:-$(uname -m)}" in \
      amd64|x86_64) t=x86_64; sum=a6d077d0a95eed5a2eba715b2dae06be954f624ccbf85758a03f389ded33118c ;; \
      arm64|aarch64) t=aarch64; sum=5aa8d74a3d906e60ea12a66ac2f37f8eef1b14cbad7182a745e393a10c23dcee ;; \
      *) echo "no Typst build for ${TARGETARCH:-$(uname -m)}" >&2; exit 1 ;; \
    esac; \
    wget -qO /tmp/typst.tar.xz "https://github.com/typst/typst/releases/download/v0.15.1/typst-$t-unknown-linux-musl.tar.xz"; \
    echo "$sum  /tmp/typst.tar.xz" | sha256sum -c -; \
    tar -xJf /tmp/typst.tar.xz -C /tmp; \
    install -m 0755 "/tmp/typst-$t-unknown-linux-musl/typst" /usr/local/bin/typst; \
    rm -rf /tmp/typst*; \
    typst --version
# Liberation Sans (Arial metrics) for the modern and India resume templates; Typst ignores other system fonts.
RUN apk add --no-cache font-liberation
# pdftotext reads an uploaded PDF resume's text on the server (src/saas/storage.ts pdfToText).
RUN apk add --no-cache poppler-utils
ENV FONT_PATH=/usr/share/fonts
# The app last, so a code change does not re-download Typst or the fonts.
COPY --from=build /app/dist ./dist
COPY email-assets ./email-assets
# Applied by dist/migrate.js on boot: schema.sql (schema.selfhost.sql with SELFHOST=1) to an empty database,
# migrations/ to an existing one.
COPY schema.sql schema.selfhost.sql ./
COPY migrations ./migrations
ARG GIT_COMMIT_HASH
# The release version: images.yml passes the vX.Y.Z tag without the v, main builds X.Y.Z-edge. /health reports it.
ARG APP_VERSION=0.1.1
ENV GIT_COMMIT_HASH=${GIT_COMMIT_HASH} APP_VERSION=${APP_VERSION}

# node:*-alpine ships an unprivileged `node` user (uid 1000) out of the box.
USER node

EXPOSE 3000
# node directly, not `npm start`: as PID 1, npm does not reliably pass SIGTERM
# on to the server, which then gets killed mid-request on `docker stop`.
CMD ["node", "dist/index.js"]

# --- Self-host (`docker build --target selfhost`): SELFHOST=1, docs/SELFHOST.md. It comes before `latex` on purpose: the
# legacy builder (no buildx) builds every stage before the target, and TeX Live is 1.6 GB the self-host image never uses.
# /data holds the install secret, the extension token and uploaded files. Created node-owned BEFORE the VOLUME line, so a
# named volume mounted there starts out owned by node. The LaTeX sandbox is not part of self-host (render-latex is 503).
FROM runtime AS selfhost
USER root
RUN mkdir -p /data && chown node:node /data
VOLUME /data
ENV SELFHOST=1 SELFHOST_DATA_DIR=/data
USER node
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=5 CMD wget -q -O /dev/null http://127.0.0.1:3000/health || exit 1

# --- LaTeX sandbox (`docker build --target latex`): compiles users' own .tex resumes (src/latex-worker.ts). ---
# Its own container, so pdflatex never runs where the API's secrets are: see the `latex` service in docker-compose.yml.
# TeX Live from Alpine with the collections common resume templates need (Jake's resume: titlesec, enumitem,
# fullpage, marvosym) and extra fonts (lato, fontawesome, ...); about 1.6 GB on top of the runtime image.
FROM runtime AS latex
USER root
RUN apk add --no-cache texlive texmf-dist-latexrecommended texmf-dist-latexextra texmf-dist-fontsrecommended texmf-dist-fontsextra && pdflatex --version | head -1
USER node
ENV PORT=3100
EXPOSE 3100
CMD ["node", "dist/latex-worker.js"]
