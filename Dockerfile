# Stage 1: Build React + Vite + Tailwind frontend into dist/web
FROM node:24-slim AS web-builder
WORKDIR /app

COPY client/package*.json ./client/
RUN npm --prefix client ci

COPY client/ ./client/
RUN npm --prefix client run build

# Stage 2: Production Node 24 runtime (with native node:sqlite)
FROM node:24-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3456

COPY package*.json ./
RUN npm ci --omit=dev

COPY src/ ./src/
COPY examples/ ./examples/
COPY --from=web-builder /app/dist/web ./dist/web

RUN mkdir -p /app/data

EXPOSE 3456

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3456) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/server/index.js"]
