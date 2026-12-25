FROM oven/bun:1.5.0-alpine AS builder

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY tsconfig.json ./
COPY src ./src

RUN bun run build

FROM alpine:3.22

RUN apk add --no-cache libstdc++ libgcc \
    && addgroup -g 1000 bun \
    && adduser -D -H -u 1000 -G bun bun \
    && mkdir -p /app/data \
    && chown -R bun:bun /app/data

WORKDIR /app

COPY --from=builder /app/dist/windwatcher /app/windwatcher

ENV NODE_ENV=production

EXPOSE 3000

USER bun

CMD ["/app/windwatcher"]
