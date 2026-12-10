# Stage 1: Compile TypeScript
FROM node:22-alpine AS builder

WORKDIR /build

COPY package.json package-lock.json* ./
ENV MONGOMS_DISABLE_POSTINSTALL=1
RUN npm ci || npm install

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Stage 2: Minimal production runtime (non-root, production dependencies only)
FROM node:22-alpine

RUN addgroup -g 10001 -S kubepulse \
    && adduser -u 10001 -S kubepulse -G kubepulse

WORKDIR /app

ENV NODE_ENV=production
ENV MONGOMS_DISABLE_POSTINSTALL=1

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev \
    && npm cache clean --force

COPY --from=builder --chown=10001:10001 /build/dist ./dist

USER 10001:10001

EXPOSE 8082

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8082/api/telemetry/health/live').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/server.js"]
