FROM oven/bun:1.5.0-alpine

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY tsconfig.json ./
COPY src ./src

RUN mkdir -p /app/data && chown -R bun:bun /app/data

ENV NODE_ENV=production

USER bun

CMD ["bun", "src/index.ts"]
