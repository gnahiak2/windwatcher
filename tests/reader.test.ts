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
  "reply_count",
] as const;

function message(fields: { ts?: unknown; latest_reply?: unknown } = {}): Record<string, unknown> {
  const raw: Record<string, unknown> = {};
  if (Object.prototype.hasOwnProperty.call(fields, "ts")) raw.ts = fields.ts;
  if (Object.prototype.hasOwnProperty.call(fields, "latest_reply")) {
    raw.latest_reply = fields.latest_reply;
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
      replies: vi.fn().mockResolvedValue(page([])),
    },
    {
      get(target, prop, receiver) {
        if (prop === "info" || prop === "history" || prop === "replies") {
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

function repliesCalls(client: FakeClient): Record<string, any>[] {
  return methodCalls(client.conversations.replies);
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
      lastActivityMs: NOW_MS - 1000,
    });
    expect(client.conversations.info).toHaveBeenCalledWith({ channel: "C123" });
    expect(client.conversations.history).toHaveBeenCalledTimes(1);
    expect(client.conversations.replies).not.toHaveBeenCalled();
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
    expect(snap.lastActivityMs).toBeNull();
  });

  it("never reads content/sender fields or calls other Slack methods", async () => {
    const client = makeClient();
    const parentTs = tsMsText(NOW_MS - 1000);
    const replyTs = tsMsText(NOW_MS - 500);
    const rawParent = message({ ts: parentTs, latest_reply: replyTs });
    const rawReply = message({ ts: replyTs });
    const rawParentInReplies = message({ ts: parentTs });

    for (const raw of [rawParent, rawReply, rawParentInReplies]) {
      for (const field of FORBIDDEN_MESSAGE_FIELDS) {
        expect(() => raw[field]).toThrow(/must not be read/);
      }
    }
    expect(() => client.conversations.members({ channel: "C1" })).toThrow(
      /unexpected Slack method/,
    );
    expect(() => client.conversations.join({ channel: "C1" })).toThrow(
      /unexpected Slack method/,
    );
    expect(() => client.users.list()).toThrow(/unexpected Slack method/);
    expect(() => client.users.info({ user: "U1" })).toThrow(/unexpected Slack method/);
    expect(() => client.chat.postMessage({ channel: "C1", text: "hi" })).toThrow(
      /unexpected Slack method/,
    );
    expect(() => client.auth.test()).toThrow(/unexpected Slack method/);

    client.conversations.history = vi.fn().mockResolvedValue(page([rawParent]));
    client.conversations.replies = vi
      .fn()
      .mockResolvedValue(page([rawParentInReplies, rawReply]));

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);
    expect(snap).toEqual({
      channelName: "general",
      createdMs: 1_600_000_000 * 1000,
      nowMs: NOW_MS,
      messageTimesMs: [NOW_MS - 1000, NOW_MS - 500],
      lastActivityMs: NOW_MS - 500,
    });
    expect(client.conversations.info).toHaveBeenCalledTimes(1);
    expect(client.conversations.history).toHaveBeenCalledTimes(1);
    expect(client.conversations.replies).toHaveBeenCalledTimes(1);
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

  it("paginates history one request at a time", async () => {
    const events: string[] = [];
    const client = makeClient();
    client.conversations.history = vi
      .fn()
      .mockImplementation(async (args: { cursor?: string }) => {
        events.push(`history:${args.cursor ?? ""}`);
        if (!args.cursor) {
          return page(
            [
              message({ ts: tsMsText(NOW_MS - 2000) }),
              message({ ts: tsMsText(NOW_MS - 1500) }),
            ],
            "H1",
          );
        }
        return page([message({ ts: tsMsText(NOW_MS - 3000) })]);
      });

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);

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
    ]);
    expect(snap.lastActivityMs).toBe(NOW_MS - 1500);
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
    expect(snap.lastActivityMs).toBe(NOW_MS);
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
    expect(snap.lastActivityMs).toBe(NOW_MS);
  });

  it("ignores malformed timestamps and non-object entries", async () => {
    const client = makeClient();
    client.conversations.history = vi.fn().mockResolvedValue(
      page([
        message({}),
        message({ ts: "" }),
        message({ ts: "abc" }),
        message({ ts: "NaN" }),
        message({ ts: "Infinity" }),
        message({ ts: "-1700000000" }),
        message({ ts: "1700000000abc" }),
        message({ ts: 1700000000 }),
        message({ ts: null }),
        null,
        "string",
        42,
        message({ ts: tsMsText(NOW_MS - 1000), latest_reply: "bad" }),
      ]),
    );

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);

    expect(snap.messageTimesMs).toEqual([NOW_MS - 1000]);
    expect(snap.lastActivityMs).toBe(NOW_MS - 1000);
    expect(client.conversations.replies).not.toHaveBeenCalled();
  });

  it("counts in-range thread replies and uses latest_reply for lastActivityMs", async () => {
    const msgA = tsMsText(NOW_MS - 3 * DAY_MS);
    const replyA = tsMsText(NOW_MS - DAY_MS);
    const msgB = tsMsText(NOW_MS - 2 * DAY_MS);
    const msgC = tsMsText(NOW_MS - 4 * DAY_MS);
    const msgD = tsMsText(NOW_MS - 5 * DAY_MS);
    const client = makeClient();
    client.conversations.history = vi.fn().mockResolvedValue(
      page([
        message({ ts: msgA, latest_reply: replyA }),
        message({ ts: msgB, latest_reply: tsMsText(NOW_MS + 1000) }),
        message({ ts: msgC, latest_reply: tsMsText(OLDEST_MS - 1) }),
        message({ ts: msgD, latest_reply: "not-a-ts" }),
      ]),
    );
    client.conversations.replies = vi
      .fn()
      .mockImplementation(async (args: { ts: string }) => {
        if (args.ts === msgA) {
          return page([message({ ts: msgA }), message({ ts: replyA })]);
        }
        return page([]);
      });

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);

    expect(snap.messageTimesMs).toEqual([
      NOW_MS - 3 * DAY_MS,
      NOW_MS - 2 * DAY_MS,
      NOW_MS - 4 * DAY_MS,
      NOW_MS - 5 * DAY_MS,
      NOW_MS - DAY_MS,
    ]);
    expect(snap.lastActivityMs).toBe(NOW_MS - DAY_MS);
    expect(repliesCalls(client).map((args) => args.ts)).toEqual([msgA, msgB, msgC]);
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

    expect(snap.messageTimesMs).toEqual([NOW_MS - 1000]);
    expect(snap.lastActivityMs).toBe(NOW_MS - 1000);
  });

  it("pages through replies with limit 200 and oldest", async () => {
    const parentTs = tsMsText(NOW_MS - 5 * DAY_MS);
    const reply1 = tsMsText(NOW_MS - 4 * DAY_MS);
    const reply2 = tsMsText(NOW_MS - 3 * DAY_MS);
    const reply3 = tsMsText(NOW_MS - 2 * DAY_MS);
    const client = makeClient();
    client.conversations.history = vi
      .fn()
      .mockResolvedValue(page([message({ ts: parentTs, latest_reply: reply3 })]));
    client.conversations.replies = vi
      .fn()
      .mockResolvedValueOnce(
        page([message({ ts: parentTs }), message({ ts: reply1 })], "R1"),
      )
      .mockResolvedValueOnce(
        page([message({ ts: reply2 }), message({ ts: reply1 })], "R2"),
      )
      .mockResolvedValueOnce(page([message({ ts: reply3 })]));

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);

    expect(client.conversations.replies).toHaveBeenCalledTimes(3);
    const replyArgs = repliesCalls(client);
    for (const args of replyArgs) {
      expect(args).toMatchObject({
        channel: "C1",
        ts: parentTs,
        oldest: String(OLDEST_SEC),
        limit: 200,
      });
    }
    expect(replyArgs[0].cursor).toBeUndefined();
    expect(replyArgs[1].cursor).toBe("R1");
    expect(replyArgs[2].cursor).toBe("R2");
    expect(snap.messageTimesMs.slice().sort((a, b) => a - b)).toEqual([
      NOW_MS - 5 * DAY_MS,
      NOW_MS - 4 * DAY_MS,
      NOW_MS - 3 * DAY_MS,
      NOW_MS - 2 * DAY_MS,
    ]);
    expect(snap.lastActivityMs).toBe(NOW_MS - 2 * DAY_MS);
  });

  it("deduplicates the parent and broadcast replies, keeping distinct ts strings at the same ms", async () => {
    const parentTs = tsMsText(NOW_MS - 4 * DAY_MS);
    const broadcastTs = tsMsText(NOW_MS - 2 * DAY_MS);
    const replyA = "1700000000.000100";
    const replyB = "1700000000.000200";
    const client = makeClient();
    client.conversations.history = vi.fn().mockResolvedValue(
      page([
        message({ ts: parentTs, latest_reply: replyB }),
        message({ ts: broadcastTs }),
      ]),
    );
    client.conversations.replies = vi.fn().mockResolvedValue(
      page([
        message({ ts: parentTs }),
        message({ ts: broadcastTs }),
        message({ ts: replyA }),
        message({ ts: replyB }),
        message({ ts: broadcastTs }),
      ]),
    );

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);

    expect(snap.messageTimesMs.slice().sort((a, b) => a - b)).toEqual([
      NOW_MS - 4 * DAY_MS,
      NOW_MS - 2 * DAY_MS,
      NOW_MS,
      NOW_MS,
    ]);
    expect(snap.lastActivityMs).toBe(NOW_MS);
  });

  it("filters reply timestamps to the 60-day range and ignores malformed reply entries", async () => {
    const parentTs = tsMsText(NOW_MS - 5 * DAY_MS);
    const client = makeClient();
    client.conversations.history = vi.fn().mockResolvedValue(
      page([
        message({
          ts: parentTs,
          latest_reply: tsMsText(NOW_MS - 1000),
        }),
      ]),
    );
    client.conversations.replies = vi.fn().mockResolvedValue(
      page([
        message({ ts: tsMsText(OLDEST_MS) }),
        message({ ts: tsMsText(OLDEST_MS - 1) }),
        message({ ts: tsMsText(NOW_MS) }),
        message({ ts: tsMsText(NOW_MS + 1) }),
        message({ ts: tsMsText(NOW_MS - 2 * DAY_MS) }),
        message({}),
        message({ ts: "" }),
        message({ ts: "abc" }),
        message({ ts: "NaN" }),
        message({ ts: "Infinity" }),
        message({ ts: "-1700000000" }),
        message({ ts: "1700000000abc" }),
        message({ ts: 1700000000 }),
        message({ ts: null }),
        null,
        "string",
        42,
      ]),
    );

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);

    expect(snap.messageTimesMs.slice().sort((a, b) => a - b)).toEqual([
      OLDEST_MS,
      NOW_MS - 5 * DAY_MS,
      NOW_MS - 2 * DAY_MS,
      NOW_MS,
    ]);
    expect(snap.lastActivityMs).toBe(NOW_MS);
    expect(client.conversations.replies.mock.calls[0][0].oldest).toBe(
      String(OLDEST_SEC),
    );
  });

  it("does not reuse thread replies across separate readChannel calls", async () => {
    const parentTs = tsMsText(NOW_MS - 3 * DAY_MS);
    const replyTs = tsMsText(NOW_MS - 2 * DAY_MS);
    const client = makeClient();
    client.conversations.history = vi
      .fn()
      .mockResolvedValue(page([message({ ts: parentTs, latest_reply: replyTs })]));
    client.conversations.replies = vi
      .fn()
      .mockResolvedValue(page([message({ ts: parentTs }), message({ ts: replyTs })]));

    const first = await readChannel(client as unknown as WebClient, "C1", NOW_MS);
    const second = await readChannel(client as unknown as WebClient, "C1", NOW_MS);

    expect(second).toEqual(first);
    expect(client.conversations.replies).toHaveBeenCalledTimes(2);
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

    it("throws NotInChannelError for not_in_channel from replies", async () => {
      const client = makeClient();
      client.conversations.history = vi.fn().mockResolvedValue(
        page([
          message({
            ts: tsMsText(NOW_MS - 1000),
            latest_reply: tsMsText(NOW_MS - 500),
          }),
        ]),
      );
      client.conversations.replies = vi
        .fn()
        .mockRejectedValue(slackError("not_in_channel"));

      await expect(
        readChannel(client as unknown as WebClient, "C1", NOW_MS),
      ).rejects.toBeInstanceOf(NotInChannelError);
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

    it("propagates other errors unchanged from a later replies page", async () => {
      const parentTs = tsMsText(NOW_MS - 1000);
      const replyTs = tsMsText(NOW_MS - 500);
      const boom = new Error("replies failed");
      const client = makeClient();
      client.conversations.history = vi
        .fn()
        .mockResolvedValue(page([message({ ts: parentTs, latest_reply: replyTs })]));
      client.conversations.replies = vi
        .fn()
        .mockResolvedValueOnce(page([message({ ts: parentTs })], "R1"))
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
    expect(client.conversations.info).toHaveBeenCalledTimes(1);
    expect(client.conversations.history).toHaveBeenCalledTimes(1);
    expect(client.conversations.replies).toHaveBeenCalledTimes(0);
  });

  it("reuses cached thread replies across sequential reads when latest_reply is unchanged", async () => {
    const parentTs = tsMsText(NOW_MS - 2 * DAY_MS);
    const replyTs = tsMsText(NOW_MS - DAY_MS);
    const client = makeClient();
    client.conversations.history = vi
      .fn()
      .mockResolvedValue(page([message({ ts: parentTs, latest_reply: replyTs })]));
    client.conversations.replies = vi
      .fn()
      .mockResolvedValue(page([message({ ts: parentTs }), message({ ts: replyTs })]));
    const reader = createChannelReader(client as unknown as WebClient);

    const first = await reader("C1", NOW_MS);
    const second = await reader("C1", NOW_MS);

    expect(second).toEqual(first);
    expect(first.messageTimesMs.slice().sort((a, b) => a - b)).toEqual([
      NOW_MS - 2 * DAY_MS,
      NOW_MS - DAY_MS,
    ]);
    expect(client.conversations.info).toHaveBeenCalledTimes(2);
    expect(client.conversations.history).toHaveBeenCalledTimes(2);
    expect(client.conversations.replies).toHaveBeenCalledTimes(1);
  });

  it("reuses cached replies but re-filters them by the current range", async () => {
    const parentTs = tsMsText(OLDEST_MS);
    const replyTs = tsMsText(OLDEST_MS + DAY_MS);
    const client = makeClient();
    client.conversations.history = vi
      .fn()
      .mockResolvedValue(page([message({ ts: parentTs, latest_reply: replyTs })]));
    client.conversations.replies = vi
      .fn()
      .mockResolvedValue(page([message({ ts: parentTs }), message({ ts: replyTs })]));
    const reader = createChannelReader(client as unknown as WebClient);

    const first = await reader("C1", NOW_MS);
    expect(first.messageTimesMs.slice().sort((a, b) => a - b)).toEqual([
      OLDEST_MS,
      OLDEST_MS + DAY_MS,
    ]);
    expect(first.lastActivityMs).toBe(OLDEST_MS + DAY_MS);

    const second = await reader("C1", NOW_MS + 2 * DAY_MS);
    expect(second.messageTimesMs).toEqual([]);
    expect(second.lastActivityMs).toBeNull();
    expect(client.conversations.replies).toHaveBeenCalledTimes(1);
  });

  it("refreshes the cached replies when latest_reply changes", async () => {
    const parentTs = tsMsText(NOW_MS - 5 * DAY_MS);
    const reply1 = tsMsText(NOW_MS - 2 * DAY_MS);
    const reply2 = tsMsText(NOW_MS - DAY_MS);
    let latestReply = reply1;
    const client = makeClient();
    client.conversations.history = vi
      .fn()
      .mockImplementation(async () =>
        page([message({ ts: parentTs, latest_reply: latestReply })]),
      );
    client.conversations.replies = vi
      .fn()
      .mockResolvedValueOnce(
        page([message({ ts: parentTs }), message({ ts: reply1 })]),
      )
      .mockResolvedValueOnce(
        page([
          message({ ts: parentTs }),
          message({ ts: reply1 }),
          message({ ts: reply2 }),
        ]),
      );
    const reader = createChannelReader(client as unknown as WebClient);

    const first = await reader("C1", NOW_MS);
    expect(first.messageTimesMs.slice().sort((a, b) => a - b)).toEqual([
      NOW_MS - 5 * DAY_MS,
      NOW_MS - 2 * DAY_MS,
    ]);

    latestReply = reply2;
    const second = await reader("C1", NOW_MS);
    expect(second.messageTimesMs.slice().sort((a, b) => a - b)).toEqual([
      NOW_MS - 5 * DAY_MS,
      NOW_MS - 2 * DAY_MS,
      NOW_MS - DAY_MS,
    ]);
    expect(client.conversations.replies).toHaveBeenCalledTimes(2);

    const third = await reader("C1", NOW_MS);
    expect(third).toEqual(second);
    expect(client.conversations.replies).toHaveBeenCalledTimes(2);
  });

  it("keeps finished threads when a later thread fails midway and retries the failed thread", async () => {
    const parentA = tsMsText(NOW_MS - 10 * DAY_MS);
    const replyA = tsMsText(NOW_MS - 9 * DAY_MS);
    const parentB = tsMsText(NOW_MS - 5 * DAY_MS);
    const replyBOld = tsMsText(NOW_MS - 4 * DAY_MS);
    const replyBNew = tsMsText(NOW_MS - 3 * DAY_MS);
    const replyBFinal = tsMsText(NOW_MS - 2 * DAY_MS);
    const boom = new Error("replies failed");
    let bPageCalls = 0;
    const client = makeClient();
    client.conversations.history = vi.fn().mockResolvedValue(
      page([
        message({ ts: parentA, latest_reply: replyA }),
        message({ ts: parentB, latest_reply: replyBFinal }),
      ]),
    );
    client.conversations.replies = vi
      .fn()
      .mockImplementation(async (args: { ts: string; cursor?: string }) => {
        if (args.ts === parentA) {
          return page([message({ ts: parentA }), message({ ts: replyA })]);
        }
        if (args.ts === parentB) {
          bPageCalls += 1;
          if (bPageCalls === 1) {
            return page([message({ ts: parentB }), message({ ts: replyBOld })], "B1");
          }
          if (bPageCalls === 2) {
            throw boom;
          }
          if (bPageCalls === 3) {
            return page([message({ ts: parentB }), message({ ts: replyBNew })], "B1");
          }
          return page([message({ ts: replyBFinal })]);
        }
        return page([]);
      });
    const reader = createChannelReader(client as unknown as WebClient);

    await expect(reader("C1", NOW_MS)).rejects.toBe(boom);

    const snap = await reader("C1", NOW_MS);
    expect(snap.messageTimesMs.slice().sort((a, b) => a - b)).toEqual([
      NOW_MS - 10 * DAY_MS,
      NOW_MS - 9 * DAY_MS,
      NOW_MS - 5 * DAY_MS,
      NOW_MS - 3 * DAY_MS,
      NOW_MS - 2 * DAY_MS,
    ]);
    expect(snap.messageTimesMs).not.toContain(NOW_MS - 4 * DAY_MS);
    expect(snap.lastActivityMs).toBe(NOW_MS - 2 * DAY_MS);
    expect(repliesCalls(client).filter((args) => args.ts === parentA)).toHaveLength(1);
    expect(repliesCalls(client).filter((args) => args.ts === parentB)).toHaveLength(4);
  });

  it("drops cached threads that are no longer in the history", async () => {
    const parentA = tsMsText(NOW_MS - 10 * DAY_MS);
    const replyA = tsMsText(NOW_MS - 9 * DAY_MS);
    const parentB = tsMsText(NOW_MS - 5 * DAY_MS);
    const replyB = tsMsText(NOW_MS - 4 * DAY_MS);
    let historyMessages = [
      message({ ts: parentA, latest_reply: replyA }),
      message({ ts: parentB, latest_reply: replyB }),
    ];
    const client = makeClient();
    client.conversations.history = vi
      .fn()
      .mockImplementation(async () => page(historyMessages));
    client.conversations.replies = vi
      .fn()
      .mockImplementation(async (args: { ts: string }) => {
        if (args.ts === parentA) return page([message({ ts: replyA })]);
        if (args.ts === parentB) return page([message({ ts: replyB })]);
        return page([]);
      });
    const reader = createChannelReader(client as unknown as WebClient);

    await reader("C1", NOW_MS);
    expect(client.conversations.replies).toHaveBeenCalledTimes(2);

    historyMessages = [message({ ts: parentB, latest_reply: replyB })];
    const second = await reader("C1", NOW_MS);
    expect(second.messageTimesMs.slice().sort((a, b) => a - b)).toEqual([
      NOW_MS - 5 * DAY_MS,
      NOW_MS - 4 * DAY_MS,
    ]);
    expect(client.conversations.replies).toHaveBeenCalledTimes(2);

    historyMessages = [
      message({ ts: parentA, latest_reply: replyA }),
      message({ ts: parentB, latest_reply: replyB }),
    ];
    await reader("C1", NOW_MS);
    expect(client.conversations.replies).toHaveBeenCalledTimes(3);
    expect(repliesCalls(client).filter((args) => args.ts === parentA)).toHaveLength(2);
    expect(repliesCalls(client).filter((args) => args.ts === parentB)).toHaveLength(1);
  });

  it("keeps separate thread caches per channel", async () => {
    const parentTs = tsMsText(NOW_MS - 5 * DAY_MS);
    const latestReply = tsMsText(NOW_MS - 2 * DAY_MS);
    const replyC1 = tsMsText(NOW_MS - 4 * DAY_MS);
    const replyC2 = tsMsText(NOW_MS - 3 * DAY_MS);
    const client = makeClient();
    client.conversations.history = vi
      .fn()
      .mockResolvedValue(page([message({ ts: parentTs, latest_reply: latestReply })]));
    client.conversations.replies = vi
      .fn()
      .mockImplementation(async (args: { channel: string }) => {
        if (args.channel === "C1") {
          return page([
            message({ ts: parentTs }),
            message({ ts: replyC1 }),
            message({ ts: latestReply }),
          ]);
        }
        return page([
          message({ ts: parentTs }),
          message({ ts: replyC2 }),
          message({ ts: latestReply }),
        ]);
      });
    const reader = createChannelReader(client as unknown as WebClient);

    const c1 = await reader("C1", NOW_MS);
    const c2 = await reader("C2", NOW_MS);

    expect(c1.messageTimesMs.slice().sort((a, b) => a - b)).toEqual([
      NOW_MS - 5 * DAY_MS,
      NOW_MS - 4 * DAY_MS,
      NOW_MS - 2 * DAY_MS,
    ]);
    expect(c2.messageTimesMs.slice().sort((a, b) => a - b)).toEqual([
      NOW_MS - 5 * DAY_MS,
      NOW_MS - 3 * DAY_MS,
      NOW_MS - 2 * DAY_MS,
    ]);
    expect(repliesCalls(client).map((args) => args.channel)).toEqual(["C1", "C2"]);

    const c1Again = await reader("C1", NOW_MS);
    expect(c1Again).toEqual(c1);
    expect(client.conversations.replies).toHaveBeenCalledTimes(2);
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

  it("drops the channel thread cache on NotInChannelError", async () => {
    const parentTs = tsMsText(NOW_MS - 5 * DAY_MS);
    const replyTs = tsMsText(NOW_MS - 4 * DAY_MS);
    const client = makeClient();
    client.conversations.info = vi
      .fn()
      .mockResolvedValueOnce({
        channel: { name: "general", created: 1_600_000_000, is_member: true },
      })
      .mockRejectedValueOnce(slackError("not_in_channel"))
      .mockResolvedValue({
        channel: { name: "general", created: 1_600_000_000, is_member: true },
      });
    client.conversations.history = vi
      .fn()
      .mockResolvedValue(page([message({ ts: parentTs, latest_reply: replyTs })]));
    client.conversations.replies = vi
      .fn()
      .mockResolvedValue(page([message({ ts: parentTs }), message({ ts: replyTs })]));
    const reader = createChannelReader(client as unknown as WebClient);

    const first = await reader("C1", NOW_MS);
    expect(client.conversations.replies).toHaveBeenCalledTimes(1);

    await expect(reader("C1", NOW_MS)).rejects.toBeInstanceOf(NotInChannelError);

    const third = await reader("C1", NOW_MS);
    expect(third).toEqual(first);
    expect(client.conversations.replies).toHaveBeenCalledTimes(2);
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
    expect(client.conversations.replies).not.toHaveBeenCalled();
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
    expect(snap.lastActivityMs).toBeNull();
    expect(client.conversations.replies).not.toHaveBeenCalled();
  });

  it("counts thread replies under an own post but not the own post itself", async () => {
    const client = makeClient();
    const ownTs = tsMsText(NOW_MS - 4 * DAY_MS);
    const replyTs = tsMsText(NOW_MS - 2 * DAY_MS);
    client.conversations.history = vi.fn().mockResolvedValue(
      page([message({ ts: ownTs, latest_reply: replyTs })]),
    );
    client.conversations.replies = vi
      .fn()
      .mockResolvedValue(page([message({ ts: ownTs }), message({ ts: replyTs })]));
    const reader = createChannelReader(
      client as unknown as WebClient,
      (_channelId, ts) => ts === ownTs,
    );

    const snap = await reader("C1", NOW_MS);

    expect(repliesCalls(client).map((args) => args.ts)).toEqual([ownTs]);
    expect(snap.messageTimesMs).toEqual([NOW_MS - 2 * DAY_MS]);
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
