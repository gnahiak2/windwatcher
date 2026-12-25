import type { WebClient } from "@slack/web-api";
import { DAY_MS } from "./types.js";
import type { ChannelMessage, ChannelSnapshot } from "./types.js";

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

type RawMessage = {
  ts?: string;
  user?: string;
  bot_id?: string;
  subtype?: string;
  thread_ts?: string;
  reply_count?: number;
  latest_reply?: string;
  // text and other fields intentionally ignored
};

type StoredMessage = {
  ts?: string;
  thread_ts?: string;
  user?: string;
  bot_id?: string;
  subtype?: string;
};

type CachedThread = {
  replyCount: number;
  latestReply: string | undefined;
  messages: StoredMessage[];
};

export type ChannelReader = (channelId: string, nowMs: number) => Promise<ChannelSnapshot>;

function toStoredMessage(msg: RawMessage): StoredMessage {
  const stored: StoredMessage = {};
  if (typeof msg.ts === "string") stored.ts = msg.ts;
  if (typeof msg.thread_ts === "string") stored.thread_ts = msg.thread_ts;
  if (typeof msg.user === "string") stored.user = msg.user;
  if (typeof msg.bot_id === "string") stored.bot_id = msg.bot_id;
  if (typeof msg.subtype === "string") stored.subtype = msg.subtype;
  return stored;
}

function latestReplyOf(msg: RawMessage): string | undefined {
  return typeof msg.latest_reply === "string" && msg.latest_reply.length > 0
    ? msg.latest_reply
    : undefined;
}

type RawUser = {
  id?: string;
  deleted?: boolean;
  is_bot?: boolean;
};

function tsToMs(ts: string): number {
  // Slack ts is seconds as a decimal string like "1234567890.123456"
  const ms = Math.floor(Number(ts) * 1000);
  return ms;
}

function toSlackTsSeconds(ms: number): string {
  return String(ms / 1000);
}

function isHumanMessage(
  msg: RawMessage,
  userById: Map<string, RawUser>,
): msg is RawMessage & { ts: string; user: string } {
  if (typeof msg.user !== "string" || msg.user.length === 0) return false;
  if (typeof msg.ts !== "string" || msg.ts.length === 0) return false;
  if (typeof msg.bot_id === "string" && msg.bot_id.length > 0) return false;
  if (
    msg.subtype !== undefined &&
    msg.subtype !== "file_share" &&
    msg.subtype !== "thread_broadcast" &&
    msg.subtype !== "me_message"
  ) {
    return false;
  }
  if (msg.user === "USLACKBOT") return false;
  const user = userById.get(msg.user);
  if (user && user.is_bot === true) return false;
  // authors not found in user data count as human
  // deactivated authors still count as human authors
  return true;
}

function isHumanMember(user: RawUser): boolean {
  if (typeof user.id !== "string" || user.id.length === 0) return false;
  if (user.id === "USLACKBOT") return false;
  if (user.is_bot === true) return false;
  if (user.deleted === true) return false;
  return true;
}

export function createChannelReader(client: WebClient): ChannelReader {
  const threadCache = new Map<string, Map<string, CachedThread>>();
  const inFlight = new Map<string, Promise<ChannelSnapshot>>();

  return (channelId: string, nowMs: number): Promise<ChannelSnapshot> => {
    const running = inFlight.get(channelId);
    if (running) return running;

    const pending = readChannelWithCache(client, channelId, nowMs, threadCache).finally(() => {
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
): Promise<ChannelSnapshot> {
  return readChannelWithCache(client, channelId, nowMs, new Map());
}

async function readChannelWithCache(
  client: WebClient,
  channelId: string,
  nowMs: number,
  threadCache: Map<string, Map<string, CachedThread>>,
): Promise<ChannelSnapshot> {
  try {
    return await readChannelUncached(client, channelId, nowMs, threadCache);
  } catch (err) {
    if (err instanceof NotInChannelError) {
      threadCache.delete(channelId);
    }
    throw err;
  }
}

async function readChannelUncached(
  client: WebClient,
  channelId: string,
  nowMs: number,
  threadCache: Map<string, Map<string, CachedThread>>,
): Promise<ChannelSnapshot> {
  // 1. conversations.info
  const info = await callSlack(() =>
    client.conversations.info({ channel: channelId }),
  );
  const channel = (info as { channel?: { name?: string; created?: number; is_member?: boolean } }).channel;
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

  // 2. history (paginated)
  const oldestMs = nowMs - 60 * DAY_MS;
  const oldest = toSlackTsSeconds(oldestMs);
  const latest = toSlackTsSeconds(nowMs);

  const historyMessages: RawMessage[] = [];
  let historyCursor: string | undefined = undefined;
  do {
    const page = await callSlack(() =>
      client.conversations.history({
        channel: channelId,
        oldest,
        latest,
        inclusive: true,
        limit: 200,
        ...(historyCursor ? { cursor: historyCursor } : {}),
      }),
    );
    const pageMessages = ((page as { messages?: RawMessage[] }).messages ?? []) as RawMessage[];
    for (const m of pageMessages) {
      historyMessages.push(m);
    }
    const next = (page as { response_metadata?: { next_cursor?: string } }).response_metadata?.next_cursor;
    historyCursor = typeof next === "string" && next.length > 0 ? next : undefined;
  } while (historyCursor);

  // 3. replies for each history message where thread_ts === ts and reply_count > 0
  const threadParents: Array<{
    ts: string;
    replyCount: number;
    latestReply: string | undefined;
  }> = [];
  const historyTs = new Set<string>();
  for (const m of historyMessages) {
    if (typeof m.ts !== "string") continue;
    historyTs.add(m.ts);
    if (
      typeof m.thread_ts === "string" &&
      m.thread_ts === m.ts &&
      typeof m.reply_count === "number" &&
      m.reply_count > 0
    ) {
      threadParents.push({
        ts: m.ts,
        replyCount: m.reply_count,
        latestReply: latestReplyOf(m),
      });
    }
  }

  let channelCache = threadCache.get(channelId);
  if (channelCache) {
    for (const parentTs of [...channelCache.keys()]) {
      if (!historyTs.has(parentTs)) channelCache.delete(parentTs);
    }
  }

  const replyMessages: StoredMessage[] = [];
  for (const parent of threadParents) {
    const parentTs = parent.ts;
    const cached = channelCache?.get(parentTs);
    if (
      cached &&
      parent.latestReply !== undefined &&
      cached.latestReply === parent.latestReply &&
      cached.replyCount === parent.replyCount
    ) {
      for (const m of cached.messages) {
        replyMessages.push(m);
      }
      continue;
    }

    const threadMessages: StoredMessage[] = [];
    let replyCursor: string | undefined = undefined;
    do {
      const page = await callSlack(() =>
        client.conversations.replies({
          channel: channelId,
          ts: parentTs,
          limit: 200,
          ...(replyCursor ? { cursor: replyCursor } : {}),
        }),
      );
      const pageMessages = ((page as { messages?: RawMessage[] }).messages ?? []) as RawMessage[];
      for (const m of pageMessages) {
        threadMessages.push(toStoredMessage(m));
      }
      const next = (page as { response_metadata?: { next_cursor?: string } }).response_metadata?.next_cursor;
      replyCursor = typeof next === "string" && next.length > 0 ? next : undefined;
    } while (replyCursor);

    if (!channelCache) {
      channelCache = new Map<string, CachedThread>();
      threadCache.set(channelId, channelCache);
    }
    channelCache.set(parentTs, {
      replyCount: parent.replyCount,
      latestReply: parent.latestReply,
      messages: threadMessages,
    });
    for (const m of threadMessages) {
      replyMessages.push(m);
    }
  }

  // 4. members (paginated)
  const memberIds: string[] = [];
  let membersCursor: string | undefined = undefined;
  do {
    const page = await callSlack(() =>
      client.conversations.members({
        channel: channelId,
        limit: 200,
        ...(membersCursor ? { cursor: membersCursor } : {}),
      }),
    );
    const pageMembers = ((page as { members?: string[] }).members ?? []) as string[];
    for (const id of pageMembers) {
      if (typeof id === "string") memberIds.push(id);
    }
    const next = (page as { response_metadata?: { next_cursor?: string } }).response_metadata?.next_cursor;
    membersCursor = typeof next === "string" && next.length > 0 ? next : undefined;
  } while (membersCursor);

  // 5. users.list (paginated)
  const userById = new Map<string, RawUser>();
  let usersCursor: string | undefined = undefined;
  do {
    const page = await callSlack(() =>
      client.users.list({
        limit: 200,
        ...(usersCursor ? { cursor: usersCursor } : {}),
      }),
    );
    const pageUsers = ((page as { members?: RawUser[] }).members ?? []) as RawUser[];
    for (const u of pageUsers) {
      if (typeof u.id === "string" && u.id.length > 0) {
        userById.set(u.id, u);
      }
    }
    const next = (page as { response_metadata?: { next_cursor?: string } }).response_metadata?.next_cursor;
    usersCursor = typeof next === "string" && next.length > 0 ? next : undefined;
  } while (usersCursor);

  // 6. users.info for members missing from users.list
  for (const memberId of memberIds) {
    if (!userById.has(memberId)) {
      const infoRes = await callSlack(() =>
        client.users.info({ user: memberId }),
      );
      const u = (infoRes as { user?: RawUser }).user;
      if (u && typeof u.id === "string" && u.id.length > 0) {
        userById.set(u.id, u);
      } else {
        // keep a placeholder so we don't look up again; missing means "unknown" (counts as human)
        userById.set(memberId, { id: memberId });
      }
    }
  }

  // build humanMemberIds (exclude bots, deactivated, USLACKBOT, no duplicates)
  const seenMember = new Set<string>();
  const humanMemberIds: string[] = [];
  for (const memberId of memberIds) {
    if (seenMember.has(memberId)) continue;
    seenMember.add(memberId);
    const u = userById.get(memberId);
    if (u && isHumanMember(u)) {
      humanMemberIds.push(memberId);
    } else if (!u) {
      // not found in user data - rule says "authors not found in the user data count as human" for authors;
      // for members, "human members exclude bots, deactivated users and USLACKBOT".
      // Unknown (not found) means we can't tell it's bot/deactivated/USLACKBOT; USLACKBOT is an id check.
      if (memberId !== "USLACKBOT") {
        humanMemberIds.push(memberId);
      }
    }
  }

  // merge history and replies in a Map keyed by original ts string
  const merged = new Map<string, RawMessage>();
  for (const m of historyMessages) {
    if (typeof m.ts === "string" && m.ts.length > 0) {
      if (!merged.has(m.ts)) merged.set(m.ts, m);
    }
  }
  for (const m of replyMessages) {
    if (typeof m.ts === "string" && m.ts.length > 0) {
      if (!merged.has(m.ts)) merged.set(m.ts, m);
    }
  }

  // filter by time window (exact boundaries) and build human message list
  const inRangeHuman: Array<RawMessage & { ts: string; user: string; tsMs: number }> = [];
  for (const m of merged.values()) {
    if (typeof m.ts !== "string") continue;
    const ms = tsToMs(m.ts);
    if (ms < oldestMs || ms > nowMs) continue;
    if (!isHumanMessage(m, userById)) continue;
    inRangeHuman.push({ ...m, ts: m.ts, user: m.user as string, tsMs: ms });
  }

  // compute hasOtherHumanReply for top-level messages
  // "hasOtherHumanReply is true only on top-level messages with an in-range human reply from a different user. It is always false on replies."
  // A reply is a message where thread_ts exists and differs from ts.
  const repliesByParent = new Map<string, Array<{ userId: string }>>();
  for (const m of inRangeHuman) {
    const isReply = typeof m.thread_ts === "string" && m.thread_ts !== m.ts;
    if (isReply && typeof m.thread_ts === "string") {
      const arr = repliesByParent.get(m.thread_ts) ?? [];
      arr.push({ userId: m.user });
      repliesByParent.set(m.thread_ts, arr);
    }
  }

  const messages: ChannelMessage[] = inRangeHuman.map((m) => {
    const isReply = typeof m.thread_ts === "string" && m.thread_ts !== m.ts;
    let hasOtherHumanReply = false;
    if (!isReply) {
      const replies = repliesByParent.get(m.ts) ?? [];
      hasOtherHumanReply = replies.some((r) => r.userId !== m.user);
    }
    return {
      tsMs: m.tsMs,
      userId: m.user,
      isReply,
      hasOtherHumanReply,
    };
  });

  return {
    channelName,
    createdMs,
    nowMs,
    humanMemberIds,
    messages,
  };
}
