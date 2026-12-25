import { describe, expect, it, vi } from "bun:test";
import type { WebClient } from "@slack/web-api";
import { NotInChannelError, createChannelReader, readChannel } from "../src/reader.js";

const DAY_MS = 86_400_000;
const NOW_MS = 1_700_000_000_000;
const NOW_SEC = NOW_MS / 1000;
const OLDEST_MS = NOW_MS - 60 * DAY_MS;
const OLDEST_SEC = OLDEST_MS / 1000;

function tsMsText(ms: number): string {
  return (ms / 1000).toFixed(6);
}

const FORBIDDEN_MESSAGE_FIELDS = [
  "text",
  "user",
  "bot_id",
  "username",
  "subtype",
  "files",
  "reactions",
  "reply_users",
  "thread_ts",
  "blocks",
  "attachments",
  "edited",
  "client_msg_id",
  "bot_profile",
] as const;

function message(
  fields: { ts?: unknown; latest_reply?: unknown; reply_count?: unknown } = {},
): Record<string, unknown> {
  const raw: Record<string, unknown> = {};
  if (Object.prototype.hasOwnProperty.call(fields, "ts")) raw.ts = fields.ts;
  if (Object.prototype.hasOwnProperty.call(fields, "latest_reply")) {
    raw.latest_reply = fields.latest_reply;
  }
  if (Object.prototype.hasOwnProperty.call(fields, "reply_count")) {
    raw.reply_count = fields.reply_count;
  }
  for (const field of FORBIDDEN_MESSAGE_FIELDS) {
    Object.defineProperty(raw, field, {
      enumerable: false,
      configurable: true,
      get() {
        throw new Error(`message.${field} must not be read`);
      },
    });
  }
  return raw;
}

function page(messages: unknown[], nextCursor = ""): Record<string, unknown> {
  return { messages, response_metadata: { next_cursor: nextCursor } };
}

type FakeClient = {
  conversations: Record<string, any>;
  users: Record<string, any>;
  chat: Record<string, any>;
  auth: Record<string, any>;
};

function makeClient(): FakeClient {
  const forbidden = (name: string) => () => {
    throw new Error(`unexpected Slack method: ${name}`);
  };
  const conversations = new Proxy<Record<string, any>>(
    {
      info: vi.fn().mockResolvedValue({
        channel: { name: "general", created: 1_600_000_000, is_member: true },
      }),
      history: vi.fn().mockResolvedValue(page([])),
    },
    {
      get(target, prop, receiver) {
        if (prop === "info" || prop === "history") {
          return Reflect.get(target, prop, receiver);
        }
        if (typeof prop === "string") return forbidden(`conversations.${prop}`);
        return Reflect.get(target, prop, receiver);
      },
    },
  );
  const proxyFor = (name: string): Record<string, any> =>
    new Proxy<Record<string, any>>(
      {},
      {
        get(_target, prop) {
          if (typeof prop === "string") return forbidden(`${name}.${prop}`);
          return undefined;
        },
      },
    );
  const namespaces: Record<string, any> = {
    conversations,
    users: proxyFor("users"),
    chat: proxyFor("chat"),
    auth: proxyFor("auth"),
  };
  return new Proxy<FakeClient>(namespaces as FakeClient, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && !(prop in namespaces)) {
        return forbidden(prop);
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

function slackError(code: string): Error & { data: { error: string } } {
  const err = new Error(code) as Error & { data: { error: string } };
  err.data = { error: code };
  return err;
}

function methodCalls(fn: { mock: { calls: unknown[][] } }): Record<string, any>[] {
  return fn.mock.calls.map((call) => call[0] as Record<string, any>);
}

function historyCalls(client: FakeClient): Record<string, any>[] {
  return methodCalls(client.conversations.history);
}

describe("readChannel", () => {
  it("reads channel info and history, building a timestamp snapshot", async () => {
    const client = makeClient();
    client.conversations.info = vi.fn().mockResolvedValue({
      channel: { name: "my-channel", created: 1_700_000, is_member: true },
    });
    client.conversations.history = vi.fn().mockResolvedValue(
      page([
        message({ ts: tsMsText(NOW_MS - 1000) }),
        message({ ts: tsMsText(NOW_MS - 5000) }),
      ]),
    );

    const snap = await readChannel(client as unknown as WebClient, "C123", NOW_MS);

    expect(snap).toEqual({
      channelName: "my-channel",
      createdMs: 1_700_000 * 1000,
      nowMs: NOW_MS,
      messageTimesMs: [NOW_MS - 1000, NOW_MS - 5000],
      threadReplies: [],
      lastActivityMs: NOW_MS - 1000,
    });
    expect(client.conversations.info).toHaveBeenCalledWith({ channel: "C123" });
    expect(client.conversations.history).toHaveBeenCalledTimes(1);
    const histArgs = client.conversations.history.mock.calls[0][0];
    expect(histArgs).toMatchObject({
      channel: "C123",
      inclusive: true,
      limit: 200,
    });
    expect(histArgs.oldest).toBe(String(OLDEST_SEC));
    expect(histArgs.latest).toBe(String(NOW_SEC));
  });

  it("returns null lastActivityMs when history is empty", async () => {
    const client = makeClient();
    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);
    expect(snap.messageTimesMs).toEqual([]);
    expect(snap.threadReplies).toEqual([]);
    expect(snap.lastActivityMs).toBeNull();
  });

  it("never reads content/sender fields or calls other Slack methods", async () => {
    const client = makeClient();
    const parentTs = tsMsText(NOW_MS - 1000);
    const replyTs = tsMsText(NOW_MS - 500);
    const otherTs = tsMsText(NOW_MS - 2000);
    const rawParent = message({ ts: parentTs, latest_reply: replyTs, reply_count: 3 });
    const rawOther = message({ ts: otherTs });

    for (const raw of [rawParent, rawOther]) {
      for (const field of FORBIDDEN_MESSAGE_FIELDS) {
        expect(() => raw[field]).toThrow(/must not be read/);
      }
    }
    expect(rawParent.reply_count).toBe(3);
    expect(rawOther.reply_count).toBeUndefined();

    expect(() => client.conversations.members({ channel: "C1" })).toThrow(
      /unexpected Slack method/,
    );
    expect(() => client.conversations.join({ channel: "C1" })).toThrow(
      /unexpected Slack method/,
    );
    expect(() => client.conversations.replies({ channel: "C1", ts: parentTs })).toThrow(
      /unexpected Slack method/,
    );
    expect(() => client.users.list()).toThrow(/unexpected Slack method/);
    expect(() => client.users.info({ user: "U1" })).toThrow(/unexpected Slack method/);
    expect(() => client.chat.postMessage({ channel: "C1", text: "hi" })).toThrow(
      /unexpected Slack method/,
    );
    expect(() => client.auth.test()).toThrow(/unexpected Slack method/);
    expect(() => (client as unknown as { team(): unknown }).team()).toThrow(
      /unexpected Slack method/,
    );

    client.conversations.history = vi.fn().mockResolvedValue(page([rawParent, rawOther]));

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);
    expect(snap).toEqual({
      channelName: "general",
      createdMs: 1_600_000_000 * 1000,
      nowMs: NOW_MS,
      messageTimesMs: [NOW_MS - 1000, NOW_MS - 500, NOW_MS - 2000],
      threadReplies: [{ atMs: NOW_MS - 1000, count: 2 }],
      lastActivityMs: NOW_MS - 500,
    });
    expect(client.conversations.info).toHaveBeenCalledTimes(1);
    expect(client.conversations.history).toHaveBeenCalledTimes(1);
  });

  it("strips leading # from channel name and throws on missing name/created", async () => {
    const client = makeClient();
    client.conversations.info = vi.fn().mockResolvedValue({
      channel: { name: "#general", created: 100, is_member: true },
    });
    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);
    expect(snap.channelName).toBe("general");

    const missingName = makeClient();
    missingName.conversations.info = vi.fn().mockResolvedValue({
      channel: { created: 100, is_member: true },
    });
    await expect(
      readChannel(missingName as unknown as WebClient, "C1", NOW_MS),
    ).rejects.toThrow(/name/i);

    const missingCreated = makeClient();
    missingCreated.conversations.info = vi.fn().mockResolvedValue({
      channel: { name: "general", is_member: true },
    });
    await expect(
      readChannel(missingCreated as unknown as WebClient, "C1", NOW_MS),
    ).rejects.toThrow(/created/i);
  });

  it("paginates history one request at a time and merges thread replies across pages", async () => {
    const events: string[] = [];
    const replyTs = tsMsText(NOW_MS - 1000);
    const client = makeClient();
    client.conversations.history = vi
      .fn()
      .mockImplementation(async (args: { cursor?: string }) => {
        events.push(`history:${args.cursor ?? ""}`);
        if (!args.cursor) {
          return page(
            [
              message({
                ts: tsMsText(NOW_MS - 2000),
                latest_reply: replyTs,
                reply_count: 3,
              }),
              message({ ts: tsMsText(NOW_MS - 1500) }),
            ],
            "H1",
          );
        }
        return page([
          message({ ts: tsMsText(NOW_MS - 3000), reply_count: 2 }),
        ]);
      });

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);

    expect(client.conversations.info).toHaveBeenCalledTimes(1);
    expect(client.conversations.history).toHaveBeenCalledTimes(2);
    expect(client.conversations.history.mock.calls[1][0].cursor).toBe("H1");
    for (const args of historyCalls(client)) {
      expect(args).toMatchObject({ channel: "C1", inclusive: true, limit: 200 });
      expect(args.oldest).toBe(String(OLDEST_SEC));
      expect(args.latest).toBe(String(NOW_SEC));
    }
    expect(events).toEqual(["history:", "history:H1"]);
    expect(snap.messageTimesMs.slice().sort((a, b) => a - b)).toEqual([
      NOW_MS - 3000,
      NOW_MS - 2000,
      NOW_MS - 1500,
      NOW_MS - 1000,
    ]);
    expect(snap.threadReplies).toEqual([
      { atMs: NOW_MS - 2000, count: 2 },
      { atMs: NOW_MS - 3000, count: 2 },
    ]);
    expect(snap.lastActivityMs).toBe(NOW_MS - 1000);
  });

  it("deduplicates by exact ts string across pages", async () => {
    const repeated = tsMsText(NOW_MS - 2000);
    const sameMsA = "1700000000.000100";
    const sameMsB = "1700000000.000200";
    const client = makeClient();
    client.conversations.history = vi
      .fn()
      .mockResolvedValueOnce(
        page(
          [message({ ts: repeated }), message({ ts: sameMsA })],
          "NEXT",
        ),
      )
      .mockResolvedValueOnce(
        page([message({ ts: repeated }), message({ ts: sameMsB })]),
      );

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);

    expect(snap.messageTimesMs.slice().sort((a, b) => a - b)).toEqual([
      NOW_MS - 2000,
      NOW_MS,
      NOW_MS,
    ]);
    expect(snap.threadReplies).toEqual([]);
    expect(snap.lastActivityMs).toBe(NOW_MS);
  });

  it("keeps distinct ts strings at the same millisecond", async () => {
    const parentTs = tsMsText(NOW_MS - 4 * DAY_MS);
    const replyTsA = "1700000000.000100";
    const replyTsB = "1700000000.000200";
    const client = makeClient();
    client.conversations.history = vi.fn().mockResolvedValue(
      page([
        message({ ts: parentTs, latest_reply: replyTsB, reply_count: 3 }),
        message({ ts: replyTsA }),
      ]),
    );

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);

    expect(snap.messageTimesMs.slice().sort((a, b) => a - b)).toEqual([
      NOW_MS - 4 * DAY_MS,
      NOW_MS,
      NOW_MS,
    ]);
    expect(snap.threadReplies).toEqual([{ atMs: NOW_MS - 4 * DAY_MS, count: 2 }]);
    expect(snap.lastActivityMs).toBe(NOW_MS);
  });

  it("deduplicates a latest_reply that also appears as a message", async () => {
    const parentA = tsMsText(NOW_MS - 3 * DAY_MS);
    const replyA = tsMsText(NOW_MS - 2 * DAY_MS);
    const parentB = tsMsText(NOW_MS - 5 * DAY_MS);
    const replyB = tsMsText(NOW_MS - 4 * DAY_MS);
    const client = makeClient();
    client.conversations.history = vi.fn().mockResolvedValue(
      page([
        message({ ts: parentA, latest_reply: replyA, reply_count: 3 }),
        message({ ts: replyA }),
        message({ ts: replyB }),
        message({ ts: parentB, latest_reply: replyB, reply_count: 4 }),
      ]),
    );

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);

    expect(snap.messageTimesMs).toEqual([
      NOW_MS - 3 * DAY_MS,
      NOW_MS - 2 * DAY_MS,
      NOW_MS - 4 * DAY_MS,
      NOW_MS - 5 * DAY_MS,
    ]);
    expect(snap.threadReplies).toEqual([
      { atMs: NOW_MS - 3 * DAY_MS, count: 2 },
      { atMs: NOW_MS - 5 * DAY_MS, count: 3 },
    ]);
    expect(snap.lastActivityMs).toBe(NOW_MS - 2 * DAY_MS);
  });

  it("keeps the exact 60-day boundaries and drops just outside them", async () => {
    const client = makeClient();
    client.conversations.history = vi.fn().mockResolvedValue(
      page([
        message({ ts: tsMsText(OLDEST_MS) }),
        message({ ts: tsMsText(OLDEST_MS - 1) }),
        message({ ts: tsMsText(NOW_MS) }),
        message({ ts: tsMsText(NOW_MS + 1) }),
        message({ ts: tsMsText(NOW_MS - 5 * DAY_MS) }),
      ]),
    );

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);

    expect(snap.messageTimesMs.slice().sort((a, b) => a - b)).toEqual([
      OLDEST_MS,
      NOW_MS - 5 * DAY_MS,
      NOW_MS,
    ]);
    expect(snap.threadReplies).toEqual([]);
    expect(snap.lastActivityMs).toBe(NOW_MS);
  });

  it("ignores malformed timestamps and non-object entries", async () => {
    const client = makeClient();
    client.conversations.history = vi.fn().mockResolvedValue(
      page([
        message({}),
        message({ ts: "" }),
        message({ ts: "abc", reply_count: 3 }),
        message({ ts: "NaN", reply_count: 3 }),
        message({ ts: "Infinity" }),
        message({ ts: "-1700000000" }),
        message({ ts: "1700000000abc" }),
        message({ ts: 1700000000 }),
        message({ ts: null }),
        null,
        "string",
        42,
        message({ ts: tsMsText(NOW_MS - 1000), latest_reply: "bad", reply_count: 1.5 }),
      ]),
    );

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);

    expect(snap.messageTimesMs).toEqual([NOW_MS - 1000]);
    expect(snap.threadReplies).toEqual([]);
    expect(snap.lastActivityMs).toBe(NOW_MS - 1000);
  });

  it("counts reply_count minus one when latest_reply is in range", async () => {
    const parentTs = tsMsText(NOW_MS - 3 * DAY_MS);
    const replyTs = tsMsText(NOW_MS - DAY_MS);
    const client = makeClient();
    client.conversations.history = vi.fn().mockResolvedValue(
      page([message({ ts: parentTs, latest_reply: replyTs, reply_count: 5 })]),
    );

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);

    expect(snap.messageTimesMs).toEqual([NOW_MS - 3 * DAY_MS, NOW_MS - DAY_MS]);
    expect(snap.threadReplies).toEqual([
      { atMs: NOW_MS - 3 * DAY_MS, count: 4 },
    ]);
    expect(snap.lastActivityMs).toBe(NOW_MS - DAY_MS);
  });

  it("uses the full reply_count when latest_reply is missing or invalid", async () => {
    const parentMissing = tsMsText(NOW_MS - 5 * DAY_MS);
    const parentInvalid = tsMsText(NOW_MS - 4 * DAY_MS);
    const parentWrongType = tsMsText(NOW_MS - 3 * DAY_MS);
    const client = makeClient();
    client.conversations.history = vi.fn().mockResolvedValue(
      page([
        message({ ts: parentMissing, reply_count: 4 }),
        message({ ts: parentInvalid, latest_reply: "nope", reply_count: 3 }),
        message({ ts: parentWrongType, latest_reply: 1700000000, reply_count: 2 }),
      ]),
    );

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);

    expect(snap.messageTimesMs).toEqual([
      NOW_MS - 5 * DAY_MS,
      NOW_MS - 4 * DAY_MS,
      NOW_MS - 3 * DAY_MS,
    ]);
    expect(snap.threadReplies).toEqual([
      { atMs: NOW_MS - 5 * DAY_MS, count: 4 },
      { atMs: NOW_MS - 4 * DAY_MS, count: 3 },
      { atMs: NOW_MS - 3 * DAY_MS, count: 2 },
    ]);
    expect(snap.lastActivityMs).toBe(NOW_MS - 3 * DAY_MS);
  });

  it("uses the full reply_count when latest_reply is out of range", async () => {
    const parentEarly = tsMsText(NOW_MS - 5 * DAY_MS);
    const parentLate = tsMsText(NOW_MS - 4 * DAY_MS);
    const client = makeClient();
    client.conversations.history = vi.fn().mockResolvedValue(
      page([
        message({
          ts: parentEarly,
          latest_reply: tsMsText(OLDEST_MS - 1),
          reply_count: 3,
        }),
        message({
          ts: parentLate,
          latest_reply: tsMsText(NOW_MS + 1),
          reply_count: 2,
        }),
      ]),
    );

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);

    expect(snap.messageTimesMs).toEqual([NOW_MS - 5 * DAY_MS, NOW_MS - 4 * DAY_MS]);
    expect(snap.threadReplies).toEqual([
      { atMs: NOW_MS - 5 * DAY_MS, count: 3 },
      { atMs: NOW_MS - 4 * DAY_MS, count: 2 },
    ]);
    expect(snap.lastActivityMs).toBe(NOW_MS - 4 * DAY_MS);
  });

  it("ignores reply_count values that are not integers above one", async () => {
    const client = makeClient();
    const messages: Record<string, unknown>[] = [
      message({
        ts: tsMsText(NOW_MS - 1000),
        latest_reply: tsMsText(NOW_MS - 500),
        reply_count: 1,
      }),
    ];
    const invalidValues: unknown[] = [
      0,
      1,
      -2,
      2.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      "3",
      null,
      true,
    ];
    invalidValues.forEach((value, i) => {
      messages.push(
        message({
          ts: tsMsText(NOW_MS - 2000 - i * 1000),
          reply_count: value,
        }),
      );
    });
    messages.push(message({ ts: tsMsText(NOW_MS - 20_000) }));
    client.conversations.history = vi.fn().mockResolvedValue(page(messages));

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);

    expect(snap.threadReplies).toEqual([]);
    expect(snap.messageTimesMs.slice().sort((a, b) => a - b)).toEqual(
      [
        NOW_MS - 500,
        NOW_MS - 1000,
        NOW_MS - 20_000,
        ...invalidValues.map((_, i) => NOW_MS - 2000 - i * 1000),
      ].sort((a, b) => a - b),
    );
    expect(snap.lastActivityMs).toBe(NOW_MS - 500);
  });

  it("adds an in-range latest_reply even without reply_count", async () => {
    const parentTs = tsMsText(NOW_MS - 2 * DAY_MS);
    const replyTs = tsMsText(NOW_MS - DAY_MS);
    const client = makeClient();
    client.conversations.history = vi.fn().mockResolvedValue(
      page([message({ ts: parentTs, latest_reply: replyTs })]),
    );

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);

    expect(snap.messageTimesMs).toEqual([NOW_MS - 2 * DAY_MS, NOW_MS - DAY_MS]);
    expect(snap.threadReplies).toEqual([]);
    expect(snap.lastActivityMs).toBe(NOW_MS - DAY_MS);
  });

  it("keeps lastActivityMs at the message ts when latest_reply is earlier", async () => {
    const client = makeClient();
    client.conversations.history = vi.fn().mockResolvedValue(
      page([
        message({
          ts: tsMsText(NOW_MS - 1000),
          latest_reply: tsMsText(NOW_MS - 5000),
        }),
      ]),
    );

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);

    expect(snap.messageTimesMs).toEqual([NOW_MS - 1000, NOW_MS - 5000]);
    expect(snap.lastActivityMs).toBe(NOW_MS - 1000);
  });

  it("keeps a thread from the previous window with its latest reply in range", async () => {
    const parentTs = tsMsText(NOW_MS - 31 * DAY_MS);
    const replyTs = tsMsText(NOW_MS - DAY_MS);
    const client = makeClient();
    client.conversations.history = vi.fn().mockResolvedValue(
      page([message({ ts: parentTs, latest_reply: replyTs, reply_count: 4 })]),
    );

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);

    expect(snap.messageTimesMs).toEqual([NOW_MS - 31 * DAY_MS, NOW_MS - DAY_MS]);
    expect(snap.threadReplies).toEqual([
      { atMs: NOW_MS - 31 * DAY_MS, count: 3 },
    ]);
    expect(snap.lastActivityMs).toBe(NOW_MS - DAY_MS);
  });

  it("does not cache between separate readChannel calls", async () => {
    const parentTs = tsMsText(NOW_MS - 3 * DAY_MS);
    const replyTs = tsMsText(NOW_MS - 2 * DAY_MS);
    const client = makeClient();
    client.conversations.history = vi
      .fn()
      .mockResolvedValue(
        page([message({ ts: parentTs, latest_reply: replyTs, reply_count: 2 })]),
      );

    const first = await readChannel(client as unknown as WebClient, "C1", NOW_MS);
    const second = await readChannel(client as unknown as WebClient, "C1", NOW_MS);

    expect(second).toEqual(first);
    expect(client.conversations.info).toHaveBeenCalledTimes(2);
    expect(client.conversations.history).toHaveBeenCalledTimes(2);
  });

  it("reads 500 threads over 3 pages with exactly 1 info call and 3 history calls", async () => {
    const client = makeClient();
    const messages: Record<string, unknown>[] = [];
    for (let i = 0; i < 500; i++) {
      const parentMs = NOW_MS - (i + 1) * 2000;
      const replyMs = parentMs + 1000;
      messages.push(
        message({
          ts: tsMsText(parentMs),
          latest_reply: tsMsText(replyMs),
          reply_count: 2,
        }),
      );
    }
    const pages = [
      page(messages.slice(0, 200), "P2"),
      page(messages.slice(200, 400), "P3"),
      page(messages.slice(400)),
    ];
    client.conversations.history = vi
      .fn()
      .mockImplementation(async (args: { cursor?: string }) => {
        if (!args.cursor) return pages[0];
        if (args.cursor === "P2") return pages[1];
        if (args.cursor === "P3") return pages[2];
        throw new Error(`unexpected cursor: ${args.cursor}`);
      });

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);

    expect(client.conversations.info).toHaveBeenCalledTimes(1);
    expect(client.conversations.history).toHaveBeenCalledTimes(3);
    expect(historyCalls(client).map((args) => args.cursor)).toEqual([
      undefined,
      "P2",
      "P3",
    ]);
    for (const args of historyCalls(client)) {
      expect(args).toMatchObject({ channel: "C1", inclusive: true, limit: 200 });
    }
    expect(snap.threadReplies).toHaveLength(500);
    expect(snap.threadReplies.every((thread) => thread.count === 1)).toBe(true);
    expect(snap.messageTimesMs).toHaveLength(1000);
  });

  describe("error handling", () => {
    it("throws NotInChannelError for not_in_channel from conversations.info", async () => {
      const client = makeClient();
      client.conversations.info = vi.fn().mockRejectedValue(slackError("not_in_channel"));
      await expect(
        readChannel(client as unknown as WebClient, "C1", NOW_MS),
      ).rejects.toBeInstanceOf(NotInChannelError);
    });

    it("throws NotInChannelError for channel_not_found from conversations.info", async () => {
      const client = makeClient();
      client.conversations.info = vi.fn().mockRejectedValue(slackError("channel_not_found"));
      await expect(
        readChannel(client as unknown as WebClient, "C1", NOW_MS),
      ).rejects.toBeInstanceOf(NotInChannelError);
    });

    it("throws NotInChannelError when is_member is false without reading history", async () => {
      const client = makeClient();
      client.conversations.info = vi.fn().mockResolvedValue({
        channel: { name: "general", created: 100, is_member: false },
      });
      const err = await readChannel(client as unknown as WebClient, "C1", NOW_MS).catch(
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(NotInChannelError);
      expect((err as Error).name).toBe("NotInChannelError");
      expect(client.conversations.history).not.toHaveBeenCalled();
    });

    it("throws NotInChannelError for not_in_channel and channel_not_found from history", async () => {
      for (const code of ["not_in_channel", "channel_not_found"]) {
        const client = makeClient();
        client.conversations.history = vi.fn().mockRejectedValue(slackError(code));
        const err = await readChannel(client as unknown as WebClient, "C1", NOW_MS).catch(
          (e: unknown) => e,
        );
        expect(err, code).toBeInstanceOf(NotInChannelError);
        expect((err as Error).message, code).toBe(code);
      }
    });

    it("propagates other errors unchanged, including on a later history page", async () => {
      const client = makeClient();
      const boom = Object.assign(new Error("ratelimited"), {
        data: { error: "ratelimited" },
        code: "slack_webapi_rate_limited_error",
      });
      client.conversations.history = vi
        .fn()
        .mockResolvedValueOnce(
          page([message({ ts: tsMsText(NOW_MS - 1000) })], "NEXT"),
        )
        .mockRejectedValueOnce(boom);

      const err = await readChannel(client as unknown as WebClient, "C1", NOW_MS).catch(
        (e: unknown) => e,
      );
      expect(err).toBe(boom);
      expect(err).not.toBeInstanceOf(NotInChannelError);
    });

    it("propagates non-slack errors unchanged", async () => {
      const client = makeClient();
      const boom = new Error("network down");
      client.conversations.info = vi.fn().mockRejectedValue(boom);
      await expect(
        readChannel(client as unknown as WebClient, "C1", NOW_MS),
      ).rejects.toBe(boom);
    });
  });
});

describe("createChannelReader", () => {
  it("shares one in-flight read for the same channel and clears it afterward", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const client = makeClient();
    client.conversations.history = vi.fn().mockImplementation(async () => {
      await gate;
      return page([message({ ts: tsMsText(NOW_MS - 1000) })]);
    });
    const reader = createChannelReader(client as unknown as WebClient);

    const first = reader("C1", NOW_MS);
    const second = reader("C1", NOW_MS);
    expect(second).toBe(first);
    release();
    const [snap1, snap2] = await Promise.all([first, second]);
    expect(snap2).toEqual(snap1);
    expect(snap1.threadReplies).toEqual([]);
    expect(client.conversations.info).toHaveBeenCalledTimes(1);
    expect(client.conversations.history).toHaveBeenCalledTimes(1);
  });

  it("reads again for sequential reads with no thread cache", async () => {
    const parentTs = tsMsText(NOW_MS - 2 * DAY_MS);
    const replyTs = tsMsText(NOW_MS - DAY_MS);
    const client = makeClient();
    client.conversations.history = vi
      .fn()
      .mockResolvedValue(
        page([message({ ts: parentTs, latest_reply: replyTs, reply_count: 2 })]),
      );
    const reader = createChannelReader(client as unknown as WebClient);

    const first = await reader("C1", NOW_MS);
    const second = await reader("C1", NOW_MS);

    expect(second).toEqual(first);
    expect(first.messageTimesMs.slice().sort((a, b) => a - b)).toEqual([
      NOW_MS - 2 * DAY_MS,
      NOW_MS - DAY_MS,
    ]);
    expect(first.threadReplies).toEqual([
      { atMs: NOW_MS - 2 * DAY_MS, count: 1 },
    ]);
    expect(client.conversations.info).toHaveBeenCalledTimes(2);
    expect(client.conversations.history).toHaveBeenCalledTimes(2);
  });

  it("does not share in-flight reads across different channels", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const client = makeClient();
    client.conversations.history = vi.fn().mockImplementation(async () => {
      await gate;
      return page([message({ ts: tsMsText(NOW_MS - 1000) })]);
    });
    const reader = createChannelReader(client as unknown as WebClient);

    const first = reader("C1", NOW_MS);
    const second = reader("C2", NOW_MS);
    expect(second).not.toBe(first);
    release();
    await Promise.all([first, second]);

    expect(client.conversations.info).toHaveBeenCalledTimes(2);
    expect(client.conversations.history).toHaveBeenCalledTimes(2);
    const channels = (client.conversations.history.mock.calls as Array<[{ channel: string }]>).map(
      (call) => call[0].channel,
    );
    expect(channels).toEqual(["C1", "C2"]);
  });

  it("starts a new read after a failure", async () => {
    const boom = new Error("history failed");
    const client = makeClient();
    client.conversations.history = vi
      .fn()
      .mockRejectedValueOnce(boom)
      .mockResolvedValue(page([]));
    const reader = createChannelReader(client as unknown as WebClient);

    await expect(reader("C1", NOW_MS)).rejects.toBe(boom);
    const snap = await reader("C1", NOW_MS);
    expect(snap.messageTimesMs).toEqual([]);
    expect(client.conversations.info).toHaveBeenCalledTimes(2);
    expect(client.conversations.history).toHaveBeenCalledTimes(2);
  });

  it("propagates NotInChannelError and can read again afterward", async () => {
    const client = makeClient();
    client.conversations.info = vi
      .fn()
      .mockRejectedValueOnce(slackError("not_in_channel"))
      .mockResolvedValue({
        channel: { name: "general", created: 1_600_000_000, is_member: true },
      });
    const reader = createChannelReader(client as unknown as WebClient);

    await expect(reader("C1", NOW_MS)).rejects.toBeInstanceOf(NotInChannelError);
    const snap = await reader("C1", NOW_MS);
    expect(snap.channelName).toBe("general");
    expect(client.conversations.info).toHaveBeenCalledTimes(2);
  });
});

describe("own posts", () => {
  it("excludes an own post from the message count and last activity", async () => {
    const client = makeClient();
    const ownTs = tsMsText(NOW_MS - 1000);
    const otherTs = tsMsText(NOW_MS - 5000);
    const olderTs = tsMsText(NOW_MS - 10_000);
    client.conversations.history = vi.fn().mockResolvedValue(
      page([
        message({ ts: olderTs }),
        message({ ts: otherTs }),
        message({ ts: ownTs }),
      ]),
    );
    const isOwnPost = vi.fn((channelId: string, ts: string) =>
      channelId === "C1" && ts === ownTs,
    );
    const reader = createChannelReader(client as unknown as WebClient, isOwnPost);

    const snap = await reader("C1", NOW_MS);

    expect(snap.messageTimesMs).toEqual([NOW_MS - 10_000, NOW_MS - 5000]);
    expect(snap.lastActivityMs).toBe(NOW_MS - 5000);
    expect(snap.threadReplies).toEqual([]);
  });

  it("returns an empty snapshot when the only message is an own post", async () => {
    const client = makeClient();
    const ownTs = tsMsText(NOW_MS - 1000);
    client.conversations.history = vi
      .fn()
      .mockResolvedValue(page([message({ ts: ownTs })]));
    const reader = createChannelReader(
      client as unknown as WebClient,
      (_channelId, ts) => ts === ownTs,
    );

    const snap = await reader("C1", NOW_MS);

    expect(snap.messageTimesMs).toEqual([]);
    expect(snap.threadReplies).toEqual([]);
    expect(snap.lastActivityMs).toBeNull();
  });

  it("counts replies under an own post but not the own post itself", async () => {
    const client = makeClient();
    const ownTs = tsMsText(NOW_MS - 4 * DAY_MS);
    const replyTs = tsMsText(NOW_MS - 2 * DAY_MS);
    const silentOwnTs = tsMsText(NOW_MS - 10 * DAY_MS);
    client.conversations.history = vi.fn().mockResolvedValue(
      page([
        message({ ts: ownTs, latest_reply: replyTs, reply_count: 3 }),
        message({ ts: silentOwnTs, reply_count: 4 }),
      ]),
    );
    const reader = createChannelReader(
      client as unknown as WebClient,
      (_channelId, ts) => ts === ownTs || ts === silentOwnTs,
    );

    const snap = await reader("C1", NOW_MS);

    expect(snap.messageTimesMs).toEqual([NOW_MS - 2 * DAY_MS]);
    expect(snap.threadReplies).toEqual([
      { atMs: NOW_MS - 4 * DAY_MS, count: 2 },
      { atMs: NOW_MS - 10 * DAY_MS, count: 4 },
    ]);
    expect(snap.lastActivityMs).toBe(NOW_MS - 2 * DAY_MS);
  });

  it("excludes only the exact own ts in the matching channel", async () => {
    const client = makeClient();
    const baseMs = NOW_MS - 10_000;
    const ownTs = "1699999990.000100";
    const otherSameMsTs = "1699999990.000200";
    expect(Math.floor(Number(ownTs) * 1000)).toBe(baseMs);
    expect(Math.floor(Number(otherSameMsTs) * 1000)).toBe(baseMs);
    client.conversations.history = vi
      .fn()
      .mockImplementation(async (args: { channel: string }) => {
        if (args.channel === "C1") {
          return page([message({ ts: ownTs }), message({ ts: otherSameMsTs })]);
        }
        return page([message({ ts: ownTs })]);
      });
    const reader = createChannelReader(
      client as unknown as WebClient,
      (channelId, ts) => channelId === "C1" && ts === ownTs,
    );

    const c1 = await reader("C1", NOW_MS);
    expect(c1.messageTimesMs).toEqual([baseMs]);
    expect(c1.lastActivityMs).toBe(baseMs);

    const c2 = await reader("C2", NOW_MS);
    expect(c2.messageTimesMs).toEqual([baseMs]);
    expect(c2.lastActivityMs).toBe(baseMs);
  });
});
