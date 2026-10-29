# Multi-stage Dockerfile for GRAFF HQ
FROM node:24-alpine AS builder

WORKDIR /app

RUN corepack enable && corepack prepare pnpm@10.19.0 --activate

COPY package.json pnpm-lock.yaml tsconfig.json tsconfig.build.json prisma.config.ts ./
COPY prisma ./prisma/

RUN pnpm install --frozen-lockfile

COPY src ./src/

RUN pnpm build

FROM node:24-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production

RUN corepack enable && corepack prepare pnpm@10.19.0 --activate && \
    apk add --no-cache ffmpeg

COPY package.json pnpm-lock.yaml prisma.config.ts ./
COPY prisma ./prisma/

RUN pnpm install --prod --frozen-lockfile && \
    pnpm exec prisma generate

COPY --from=builder /app/dist ./dist/

USER node

EXPOSE 3000

HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/health').then(r => r.ok ? process.exit(0) : process.exit(1)).catch(() => process.exit(1))"

CMD ["node", "dist/src/main.js"]
