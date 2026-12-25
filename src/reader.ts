import type { WebClient } from "@slack/web-api";
import { DAY_MS } from "./types.js";
import type { ChannelSnapshot } from "./types.js";

export class NotInChannelError extends Error {
  constructor(message = "not in channel") {
    super(message);
    this.name = "NotInChannelError";
  }
}

type SlackErrorData = { error?: string };
type SlackErrorLike = { data?: SlackErrorData };

function getSlackErrorCode(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const data = (err as SlackErrorLike).data;
  if (typeof data !== "object" || data === null) return undefined;
  const code = data.error;
  return typeof code === "string" ? code : undefined;
}

function wrapSlackError(err: unknown): never {
  const code = getSlackErrorCode(err);
  if (code === "not_in_channel" || code === "channel_not_found") {
    throw new NotInChannelError(code);
  }
  throw err;
}

async function callSlack<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    return wrapSlackError(err);
  }
}

export type ChannelReader = (channelId: string, nowMs: number) => Promise<ChannelSnapshot>;

interface CachedThread {
  latestReply: string;
  replyTs: string[];
}

type ChannelThreadCache = Map<string, CachedThread>;

function tsToMs(value: unknown): number | null {
  // Slack ts is seconds as a decimal string like "1234567890.123456"
  if (typeof value !== "string" || value.length === 0) return null;
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  const ms = Math.floor(seconds * 1000);
  if (!Number.isFinite(ms)) return null;
  return ms;
}

function toSlackTsSeconds(ms: number): string {
  return String(ms / 1000);
}

function nextCursor(page: unknown): string | undefined {
  const next = (page as { response_metadata?: { next_cursor?: unknown } })
    .response_metadata?.next_cursor;
  return typeof next === "string" && next.length > 0 ? next : undefined;
}

async function readThreadReplyTs(
  client: WebClient,
  channelId: string,
  parentTs: string,
  oldest: string,
): Promise<string[]> {
  const seenTs = new Set<string>();
  const replyTs: string[] = [];
  let cursor: string | undefined = undefined;
  do {
    const page = await callSlack(() =>
      client.conversations.replies({
        channel: channelId,
        ts: parentTs,
        oldest,
        limit: 200,
        ...(cursor ? { cursor } : {}),
      }),
    );
    const rawMessages = (page as { messages?: unknown }).messages;
    if (Array.isArray(rawMessages)) {
      for (const raw of rawMessages) {
        if (typeof raw !== "object" || raw === null) continue;
        const rawTs = (raw as { ts?: unknown }).ts;
        if (
          typeof rawTs === "string" &&
          rawTs.length > 0 &&
          tsToMs(rawTs) !== null &&
          !seenTs.has(rawTs)
        ) {
          seenTs.add(rawTs);
          replyTs.push(rawTs);
        }
      }
    }
    cursor = nextCursor(page);
  } while (cursor);
  return replyTs;
}

export type IsOwnPost = (channelId: string, ts: string) => boolean;

export function createChannelReader(
  client: WebClient,
  isOwnPost?: IsOwnPost,
): ChannelReader {
  const inFlight = new Map<string, Promise<ChannelSnapshot>>();
  const caches = new Map<string, ChannelThreadCache>();

  return (channelId: string, nowMs: number): Promise<ChannelSnapshot> => {
    const running = inFlight.get(channelId);
    if (running) return running;

    let cache = caches.get(channelId);
    if (cache === undefined) {
      cache = new Map();
      caches.set(channelId, cache);
    }

    const pending = readChannelWithCache(client, channelId, nowMs, cache, isOwnPost)
      .catch((err) => {
        if (err instanceof NotInChannelError) {
          caches.delete(channelId);
        }
        throw err;
      })
      .finally(() => {
        inFlight.delete(channelId);
      });
    inFlight.set(channelId, pending);
    return pending;
  };
}

export async function readChannel(
  client: WebClient,
  channelId: string,
  nowMs: number,
  isOwnPost?: IsOwnPost,
): Promise<ChannelSnapshot> {
  return readChannelWithCache(client, channelId, nowMs, undefined, isOwnPost);
}

async function readChannelWithCache(
  client: WebClient,
  channelId: string,
  nowMs: number,
  threadCache: ChannelThreadCache | undefined,
  isOwnPost: IsOwnPost | undefined,
): Promise<ChannelSnapshot> {
  // 1. conversations.info
  const info = await callSlack(() =>
    client.conversations.info({ channel: channelId }),
  );
  const channel = (info as { channel?: { name?: unknown; created?: unknown; is_member?: unknown } }).channel;
  const rawName = channel?.name;
  if (typeof rawName !== "string" || rawName.length === 0) {
    throw new Error("channel name is missing");
  }
  const channelName = rawName.startsWith("#") ? rawName.slice(1) : rawName;
  const created = channel?.created;
  if (typeof created !== "number" || !Number.isFinite(created)) {
    throw new Error("channel created time is missing");
  }
  if (channel?.is_member === false) {
    throw new NotInChannelError("not_in_channel");
  }
  const createdMs = created * 1000;

  // 2. conversations.history, paginated. Each page is reduced to timestamps immediately.
  const oldestMs = nowMs - 60 * DAY_MS;
  const oldest = toSlackTsSeconds(oldestMs);
  const latest = toSlackTsSeconds(nowMs);

  const seenTs = new Set<string>();
  const messageTimesMs: number[] = [];
  let lastActivityMs: number | null = null;

  const noteActivity = (ms: number): void => {
    if (lastActivityMs === null || ms > lastActivityMs) {
      lastActivityMs = ms;
    }
  };

  const threads = new Map<string, string>();
  let cursor: string | undefined = undefined;
  do {
    const page = await callSlack(() =>
      client.conversations.history({
        channel: channelId,
        oldest,
        latest,
        inclusive: true,
        limit: 200,
        ...(cursor ? { cursor } : {}),
      }),
    );
    const rawMessages = (page as { messages?: unknown }).messages;
    if (Array.isArray(rawMessages)) {
      for (const raw of rawMessages) {
        if (typeof raw !== "object" || raw === null) continue;
        const message = raw as { ts?: unknown; latest_reply?: unknown };
        const rawTs = message.ts;
        let parentTs: string | null = null;
        if (typeof rawTs === "string" && rawTs.length > 0) {
          const ms = tsToMs(rawTs);
          if (ms !== null) {
            parentTs = rawTs;
            if (ms >= oldestMs && ms <= nowMs && !isOwnPost?.(channelId, rawTs)) {
              if (!seenTs.has(rawTs)) {
                seenTs.add(rawTs);
                messageTimesMs.push(ms);
              }
              noteActivity(ms);
            }
          }
        }
        const rawLatestReply = message.latest_reply;
        if (typeof rawLatestReply === "string" && rawLatestReply.length > 0) {
          const replyMs = tsToMs(rawLatestReply);
          if (replyMs !== null) {
            if (
              replyMs >= oldestMs &&
              replyMs <= nowMs &&
              !isOwnPost?.(channelId, rawLatestReply)
            ) {
              noteActivity(replyMs);
            }
            if (parentTs !== null) {
              threads.set(parentTs, rawLatestReply);
            }
          }
        }
      }
    }
    cursor = nextCursor(page);
  } while (cursor);

  if (threadCache) {
    for (const parentTs of [...threadCache.keys()]) {
      if (!threads.has(parentTs)) {
        threadCache.delete(parentTs);
      }
    }
  }

  // 3. conversations.replies for each thread, paginated. Timestamps only.
  for (const [parentTs, latestReply] of threads) {
    const cached = threadCache?.get(parentTs);
    let replyTs: string[];
    if (cached && cached.latestReply === latestReply) {
      replyTs = cached.replyTs;
    } else {
      replyTs = await readThreadReplyTs(client, channelId, parentTs, oldest);
      if (threadCache) {
        threadCache.set(parentTs, { latestReply, replyTs });
      }
    }

    for (const ts of replyTs) {
      const ms = tsToMs(ts);
      if (ms === null) continue;
      if (ms < oldestMs || ms > nowMs) continue;
      if (isOwnPost?.(channelId, ts)) continue;
      if (!seenTs.has(ts)) {
        seenTs.add(ts);
        messageTimesMs.push(ms);
      }
      noteActivity(ms);
    }
  }

  return {
    channelName,
    createdMs,
    nowMs,
    messageTimesMs,
    lastActivityMs,
  };
}
