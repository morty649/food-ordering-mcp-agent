# Stage 1: Build React + Vite + TypeScript SPA into frontend/dist/
FROM node:22-alpine AS frontend-builder

WORKDIR /build

COPY frontend/package*.json ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi

COPY frontend/ ./
RUN npm run build

# Stage 2: Python 3.12 runtime (Hugging Face Spaces compatible, UID 1000, port 7860)
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_LINK_MODE=copy \
    UV_NO_CACHE=1 \
    HOME=/home/user \
    PATH="/app/.venv/bin:$PATH"

COPY --from=ghcr.io/astral-sh/uv:0.6 /uv /usr/local/bin/uv

RUN useradd -m -u 1000 user \
    && mkdir -p /app \
    && chown -R 1000:1000 /app /home/user

WORKDIR /app
USER 1000

# Install locked Python dependencies into /app/.venv as UID 1000
COPY --chown=1000:1000 pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev

# Copy application code, seed data, schema, and built frontend
COPY --chown=1000:1000 app ./app
COPY --chown=1000:1000 data ./data
COPY --chown=1000:1000 schema.sql seed.py ./
COPY --chown=1000:1000 --from=frontend-builder /build/dist ./frontend/dist

EXPOSE 7860

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD sh -c "python -c \"import os, urllib.request; urllib.request.urlopen(f'http://127.0.0.1:{os.environ.get(\"PORT\", \"7860\")}/api/health', timeout=3)\"" || exit 1

# Run uvicorn directly from the venv (supports dynamic $PORT on Render/Fly/Railway and 7860 on HF Spaces)
CMD ["sh", "-c", "exec /app/.venv/bin/uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-7860} --proxy-headers --forwarded-allow-ips='*'"]
