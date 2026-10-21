FROM node:22-bookworm-slim AS build

WORKDIR /app
COPY package.json package-lock.json* tsconfig.base.json ./
COPY packages ./packages
COPY apps/api/package.json ./apps/api/package.json
COPY apps/worker/package.json ./apps/worker/package.json
COPY apps/web/package.json ./apps/web/package.json

RUN npm ci --include=dev
COPY apps/worker ./apps/worker
RUN npm run db:generate
RUN npm run build -w @clipforge/shared \
    && npm run build -w @clipforge/database \
    && npm run build -w @clipforge/storage \
    && npm run build -w @clipforge/queue \
    && npm run build -w @clipforge/video \
    && npm run build -w @clipforge/worker
RUN npm prune --omit=dev

# Build the PO Token provider once and run it in script mode inside the worker.
# This avoids provisioning an additional Railway service on constrained plans.
RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates \
    && git clone --depth 1 --branch 2.0.0 https://github.com/Brainicism/bgutil-ytdlp-pot-provider.git /opt/bgutil-provider \
    && cd /opt/bgutil-provider/server \
    && npm ci --no-audit --no-fund \
    && npx tsc \
    && rm -rf /var/lib/apt/lists/*

# The Python image already contains the interpreter and pip.  Starting from it
# avoids installing a second Python runtime during the Railway image build.
FROM python:3.15-slim-bookworm AS runtime

COPY --from=build /usr/local /usr/local

RUN groupadd --gid 1000 node \
    && useradd --uid 1000 --gid node --create-home node

ARG WHISPER_MODEL=base

COPY apps/worker/requirements.txt /tmp/worker-requirements.txt
# YouTube changes frequently. yt-dlp recommends its nightly channel when the
# stable release starts failing against a current player response.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates tini fontconfig fonts-dejavu-core fonts-liberation2 \
    && python3 -m pip install --no-cache-dir --break-system-packages -r /tmp/worker-requirements.txt \
    && python3 -m pip install --no-cache-dir --break-system-packages --pre --upgrade "yt-dlp[default,curl-cffi]" \
    && fc-cache -f \
    && rm -f /tmp/worker-requirements.txt \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    FFMPEG_PATH=ffmpeg \
    FFPROBE_PATH=ffprobe \
    YTDLP_PATH=yt-dlp \
    YTDLP_POT_PROVIDER_HOME=/opt/bgutil-provider/server \
    PYTHON_PATH=python3 \
    HF_HOME=/opt/clipforge/huggingface \
    WHISPER_MODEL=${WHISPER_MODEL} \
    WHISPER_DEVICE=cpu \
    WHISPER_COMPUTE_TYPE=int8 \
    WORKER_TEMP_DIR=/tmp/clipforge

# Do not download the Whisper model while building the image.  Model artifacts
# are large enough to make constrained Railway builders terminate the build;
# faster-whisper downloads and caches the configured model on its first use.
RUN mkdir -p "${HF_HOME}" "${WORKER_TEMP_DIR}" \
    && chown -R node:node /opt/clipforge "${WORKER_TEMP_DIR}"

WORKDIR /app
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/apps/worker/dist ./apps/worker/dist
COPY --from=build --chown=node:node /app/apps/worker/python ./apps/worker/python
COPY --from=build --chown=node:node /app/apps/worker/package.json ./apps/worker/package.json
COPY --from=build --chown=node:node /app/packages ./packages
COPY --from=build --chown=node:node /opt/bgutil-provider/server /opt/bgutil-provider/server

USER node
HEALTHCHECK --interval=30s --timeout=12s --start-period=90s --retries=3 \
    CMD ["node", "apps/worker/dist/healthcheck.js"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "apps/worker/dist/index.js"]
