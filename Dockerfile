FROM node:20-bookworm-slim AS frontend-builder

WORKDIR /app

# Install frontend dependencies and build static assets.
COPY package.json package-lock.json ./
COPY tsconfig.json ./
COPY vite.config.ts ./
COPY index.html ./
COPY web-v2 ./web-v2
RUN npm ci && npm run build:web

FROM python:3.13-slim AS runtime

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

# Install backend dependencies.
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

# Copy backend source and runtime resources.
COPY run.py ./
COPY server ./server
COPY configs ./configs
COPY template.json ./
COPY version.json ./

# Copy built frontend assets from builder stage.
COPY --from=frontend-builder /app/dist ./dist

VOLUME ["/app/logs"]

EXPOSE 8000

CMD ["python3", "run.py"]
