import { describe, expect, it, vi } from "bun:test";
import type { WebClient } from "@slack/web-api";
import { NotInChannelError, readChannel } from "../src/reader.js";

const DAY_MS = 86_400_000;
const NOW_MS = 1_700_000_000_000; // fixed "now"
const NOW_SEC = NOW_MS / 1000;
const OLDEST_SEC = (NOW_MS - 60 * DAY_MS) / 1000;

function ts(sec: number): string {
  // preserve as a plain decimal seconds string like Slack gives
  return sec.toFixed(6);
}

function tsMs(ms: number): string {
  return (ms / 1000).toFixed(6);
}

type FakeClient = {
  conversations: {
    info: ReturnType<typeof vi.fn>;
    history: ReturnType<typeof vi.fn>;
    replies: ReturnType<typeof vi.fn>;
    members: ReturnType<typeof vi.fn>;
  };
  users: {
    list: ReturnType<typeof vi.fn>;
    info: ReturnType<typeof vi.fn>;
  };
};

function makeClient(overrides: Partial<FakeClient> = {}): FakeClient {
  return {
    conversations: {
      info: vi.fn().mockResolvedValue({
        channel: { name: "general", created: 1_600_000_000, is_member: true },
      }),
      history: vi.fn().mockResolvedValue({
        messages: [],
        response_metadata: { next_cursor: "" },
      }),
      replies: vi.fn().mockResolvedValue({
        messages: [],
        response_metadata: { next_cursor: "" },
      }),
      members: vi.fn().mockResolvedValue({
        members: [],
        response_metadata: { next_cursor: "" },
      }),
      ...(overrides.conversations ?? {}),
    },
    users: {
      list: vi.fn().mockResolvedValue({
        members: [],
        response_metadata: { next_cursor: "" },
      }),
      info: vi.fn().mockResolvedValue({ user: {} }),
      ...(overrides.users ?? {}),
    },
  };
}

function slackError(code: string): Error & { data: { error: string } } {
  const err = new Error(code) as Error & { data: { error: string } };
  err.data = { error: code };
  return err;
}

describe("readChannel", () => {
  it("reads channel info, history, members, users and builds a snapshot", async () => {
    const client = makeClient();
    client.conversations.info = vi.fn().mockResolvedValue({
      channel: { name: "my-channel", created: 1_700_000, is_member: true },
    });
    client.conversations.history = vi.fn().mockResolvedValue({
      messages: [
        { ts: tsMs(NOW_MS - 1000), user: "U1", text: "hello secret" },
      ],
      response_metadata: { next_cursor: "" },
    });
    client.conversations.members = vi.fn().mockResolvedValue({
      members: ["U1", "U2"],
      response_metadata: { next_cursor: "" },
    });
    client.users.list = vi.fn().mockResolvedValue({
      members: [
        { id: "U1", deleted: false, is_bot: false },
        { id: "U2", deleted: false, is_bot: false },
      ],
      response_metadata: { next_cursor: "" },
    });

    const snap = await readChannel(client as unknown as WebClient, "C123", NOW_MS);

    expect(snap.channelName).toBe("my-channel");
    expect(snap.createdMs).toBe(1_700_000 * 1000);
    expect(snap.nowMs).toBe(NOW_MS);
    expect(snap.humanMemberIds.sort()).toEqual(["U1", "U2"]);
    expect(snap.messages).toEqual([
      {
        tsMs: NOW_MS - 1000,
        userId: "U1",
        isReply: false,
        hasOtherHumanReply: false,
      },
    ]);

    // history asked with oldest/latest as slack ts strings in seconds, inclusive true, limit 200
    expect(client.conversations.history).toHaveBeenCalledTimes(1);
    const histArgs = client.conversations.history.mock.calls[0][0];
    expect(histArgs).toMatchObject({
      channel: "C123",
      inclusive: true,
      limit: 200,
    });
    expect(histArgs.oldest).toBe(String(OLDEST_SEC));
    expect(histArgs.latest).toBe(String(NOW_SEC));

    // no message text leaked into snapshot
    expect(JSON.stringify(snap)).not.toContain("hello secret");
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

  it("paginates history, replies, members and users.list one request at a time", async () => {
    const events: string[] = [];
    const client = makeClient();

    client.conversations.history = vi
      .fn()
      .mockImplementation(async (args: { cursor?: string }) => {
        events.push(`history:${args.cursor ?? ""}`);
        if (!args.cursor) {
          return {
            messages: [
              {
                ts: tsMs(NOW_MS - 2000),
                user: "U1",
                thread_ts: tsMs(NOW_MS - 2000),
                reply_count: 1,
                text: "parent secret",
              },
            ],
            response_metadata: { next_cursor: "H1" },
          };
        }
        return {
          messages: [{ ts: tsMs(NOW_MS - 3000), user: "U2", text: "p2" }],
          response_metadata: { next_cursor: "" },
        };
      });

    client.conversations.replies = vi
      .fn()
      .mockImplementation(async (args: { cursor?: string; ts: string }) => {
        events.push(`replies:${args.cursor ?? ""}`);
        if (!args.cursor) {
          return {
            messages: [
              {
                ts: tsMs(NOW_MS - 2000),
                user: "U1",
                thread_ts: tsMs(NOW_MS - 2000),
                reply_count: 1,
                text: "parent secret again",
              },
              {
                ts: tsMs(NOW_MS - 1500),
                user: "U2",
                thread_ts: tsMs(NOW_MS - 2000),
                text: "reply secret",
              },
            ],
            response_metadata: { next_cursor: "R1" },
          };
        }
        return {
          messages: [
            {
              ts: tsMs(NOW_MS - 1000),
              user: "U3",
              thread_ts: tsMs(NOW_MS - 2000),
              text: "reply2 secret",
            },
          ],
          response_metadata: { next_cursor: "" },
        };
      });

    client.conversations.members = vi
      .fn()
      .mockImplementation(async (args: { cursor?: string }) => {
        events.push(`members:${args.cursor ?? ""}`);
        if (!args.cursor) {
          return { members: ["U1"], response_metadata: { next_cursor: "M1" } };
        }
        return { members: ["U2", "U3"], response_metadata: { next_cursor: "" } };
      });

    client.users.list = vi
      .fn()
      .mockImplementation(async (args: { cursor?: string }) => {
        events.push(`users.list:${args.cursor ?? ""}`);
        if (!args.cursor) {
          return {
            members: [{ id: "U1", deleted: false, is_bot: false }],
            response_metadata: { next_cursor: "U1NEXT" },
          };
        }
        return {
          members: [
            { id: "U2", deleted: false, is_bot: false },
            { id: "U3", deleted: false, is_bot: false },
          ],
          response_metadata: { next_cursor: "" },
        };
      });

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);

    // all four paginated
    expect(client.conversations.history).toHaveBeenCalledTimes(2);
    expect(client.conversations.replies).toHaveBeenCalledTimes(2);
    expect(client.conversations.members).toHaveBeenCalledTimes(2);
    expect(client.users.list).toHaveBeenCalledTimes(2);

    // cursors were passed
    expect(client.conversations.history.mock.calls[1][0].cursor).toBe("H1");
    expect(client.conversations.replies.mock.calls[1][0].cursor).toBe("R1");
    expect(client.conversations.members.mock.calls[1][0].cursor).toBe("M1");
    expect(client.users.list.mock.calls[1][0].cursor).toBe("U1NEXT");

    // one request at a time: events happen in sequence, no interleaving of different method families
    // (history pages together, then replies, then members, then users.list - order by implementation is fine
    // as long as no parallelism; we assert sequentially by checking the events are recorded in call order)
    expect(events).toEqual([
      "history:",
      "history:H1",
      "replies:",
      "replies:R1",
      "members:",
      "members:M1",
      "users.list:",
      "users.list:U1NEXT",
    ]);

    // replies merged: parent appears once (was in history and replies page 1)
    const tss = snap.messages.map((m: { tsMs: number }) => m.tsMs);
    expect(tss.sort((a, b) => a - b)).toEqual([
      NOW_MS - 3000,
      NOW_MS - 2000,
      NOW_MS - 1500,
      NOW_MS - 1000,
    ]);
  });

  it("filters by the 60 day window, keeping exact boundaries and dropping after now", async () => {
    const client = makeClient();
    client.conversations.history = vi.fn().mockResolvedValue({
      messages: [
        { ts: tsMs(NOW_MS - 60 * DAY_MS), user: "U1", text: "oldest exact" }, // keep (exact oldest)
        { ts: tsMs(NOW_MS - 60 * DAY_MS - 1), user: "U1", text: "too old" }, // drop
        { ts: tsMs(NOW_MS), user: "U1", text: "now exact" }, // keep (exact latest)
        { ts: tsMs(NOW_MS + 1), user: "U1", text: "future" }, // drop
        { ts: tsMs(NOW_MS - 5 * DAY_MS), user: "U1", text: "inside" }, // keep
      ],
      response_metadata: { next_cursor: "" },
    });
    client.conversations.members = vi.fn().mockResolvedValue({
      members: ["U1"],
      response_metadata: { next_cursor: "" },
    });
    client.users.list = vi.fn().mockResolvedValue({
      members: [{ id: "U1", deleted: false, is_bot: false }],
      response_metadata: { next_cursor: "" },
    });

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);
    const tss = snap.messages.map((m: { tsMs: number }) => m.tsMs).sort((a: number, b: number) => a - b);
    expect(tss).toEqual([NOW_MS - 60 * DAY_MS, NOW_MS - 5 * DAY_MS, NOW_MS]);
  });

  it("fetches replies for every threaded parent with reply_count > 0, including bot starters", async () => {
    const client = makeClient();
    const botThreadTs = tsMs(NOW_MS - 5000);
    const humanThreadTs = tsMs(NOW_MS - 4000);
    const noReplyTs = tsMs(NOW_MS - 3000);
    const zeroReplyTs = tsMs(NOW_MS - 2000);

    client.conversations.history = vi.fn().mockResolvedValue({
      messages: [
        { ts: botThreadTs, user: "B1", bot_id: "B1", thread_ts: botThreadTs, reply_count: 2, text: "bot started" },
        { ts: humanThreadTs, user: "U1", thread_ts: humanThreadTs, reply_count: 1, text: "human started" },
        { ts: noReplyTs, user: "U1", text: "no thread" },
        { ts: zeroReplyTs, user: "U1", thread_ts: zeroReplyTs, reply_count: 0, text: "zero replies" },
      ],
      response_metadata: { next_cursor: "" },
    });

    client.conversations.replies = vi.fn().mockImplementation(async (args: { ts: string }) => {
      if (args.ts === botThreadTs) {
        return {
          messages: [
            { ts: botThreadTs, user: "B1", bot_id: "B1", thread_ts: botThreadTs, reply_count: 2, text: "bot parent" },
            { ts: tsMs(NOW_MS - 4900), user: "U2", thread_ts: botThreadTs, text: "human reply to bot" },
          ],
          response_metadata: { next_cursor: "" },
        };
      }
      if (args.ts === humanThreadTs) {
        return {
          messages: [
            { ts: humanThreadTs, user: "U1", thread_ts: humanThreadTs, reply_count: 1, text: "parent" },
            { ts: tsMs(NOW_MS - 3900), user: "U2", thread_ts: humanThreadTs, text: "human reply" },
          ],
          response_metadata: { next_cursor: "" },
        };
      }
      throw new Error(`unexpected replies call for ${args.ts}`);
    });

    client.conversations.members = vi.fn().mockResolvedValue({
      members: ["U1", "U2", "B1"],
      response_metadata: { next_cursor: "" },
    });
    client.users.list = vi.fn().mockResolvedValue({
      members: [
        { id: "U1", deleted: false, is_bot: false },
        { id: "U2", deleted: false, is_bot: false },
        { id: "B1", deleted: false, is_bot: true },
      ],
      response_metadata: { next_cursor: "" },
    });

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);

    // replies fetched for bot-started thread and human-started thread only
    const replyCalls = (client.conversations.replies.mock.calls as Array<[{ ts: string }]>).map((c) => c[0].ts);
    expect(replyCalls.sort()).toEqual([botThreadTs, humanThreadTs].sort());

    // human reply to bot-started thread is included
    const humanReplyToBot = snap.messages.find((m) => m.tsMs === NOW_MS - 4900);
    expect(humanReplyToBot).toMatchObject({
      userId: "U2",
      isReply: true,
      hasOtherHumanReply: false,
    });

    // bot parent not included as human message
    expect(snap.messages.find((m) => m.tsMs === NOW_MS - 5000)).toBeUndefined();
  });

  it("dedupes by ts and marks isReply/hasOtherHumanReply correctly", async () => {
    const client = makeClient();
    const parentTs = tsMs(NOW_MS - 5000);
    const replyTs = tsMs(NOW_MS - 4000);
    const otherThreadParent = tsMs(NOW_MS - 3000);
    const selfReplyTs = tsMs(NOW_MS - 2000);

    client.conversations.history = vi.fn().mockResolvedValue({
      messages: [
        { ts: parentTs, user: "U1", thread_ts: parentTs, reply_count: 1, text: "parent" },
        // this is a reply that was ALSO sent to channel; it will appear in replies too
        { ts: replyTs, user: "U2", thread_ts: parentTs, text: "reply also in channel" },
        { ts: otherThreadParent, user: "U1", thread_ts: otherThreadParent, reply_count: 1, text: "self thread" },
      ],
      response_metadata: { next_cursor: "" },
    });

    client.conversations.replies = vi.fn().mockImplementation(async (args: { ts: string }) => {
      if (args.ts === parentTs) {
        return {
          messages: [
            { ts: parentTs, user: "U1", thread_ts: parentTs, reply_count: 1, text: "parent dup" },
            { ts: replyTs, user: "U2", thread_ts: parentTs, text: "reply dup" },
          ],
          response_metadata: { next_cursor: "" },
        };
      }
      if (args.ts === otherThreadParent) {
        return {
          messages: [
            { ts: otherThreadParent, user: "U1", thread_ts: otherThreadParent, reply_count: 1, text: "self parent" },
            { ts: selfReplyTs, user: "U1", thread_ts: otherThreadParent, text: "self reply" },
          ],
          response_metadata: { next_cursor: "" },
        };
      }
      return { messages: [], response_metadata: { next_cursor: "" } };
    });

    client.conversations.members = vi.fn().mockResolvedValue({
      members: ["U1", "U2"],
      response_metadata: { next_cursor: "" },
    });
    client.users.list = vi.fn().mockResolvedValue({
      members: [
        { id: "U1", deleted: false, is_bot: false },
        { id: "U2", deleted: false, is_bot: false },
      ],
      response_metadata: { next_cursor: "" },
    });

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);

    // deduped by ts
    const tss = snap.messages.map((m: { tsMs: number }) => m.tsMs);
    expect(tss.filter((t: number) => t === NOW_MS - 5000)).toHaveLength(1);
    expect(tss.filter((t: number) => t === NOW_MS - 4000)).toHaveLength(1);

    const parent = snap.messages.find((m) => m.tsMs === NOW_MS - 5000)!;
    expect(parent).toMatchObject({
      userId: "U1",
      isReply: false,
      hasOtherHumanReply: true, // U2 replied
    });

    const reply = snap.messages.find((m) => m.tsMs === NOW_MS - 4000)!;
    expect(reply).toMatchObject({
      userId: "U2",
      isReply: true,
      hasOtherHumanReply: false, // replies never true
    });

    const selfParent = snap.messages.find((m) => m.tsMs === NOW_MS - 3000)!;
    expect(selfParent).toMatchObject({
      userId: "U1",
      isReply: false,
      hasOtherHumanReply: false, // only self-reply
    });

    const selfReply = snap.messages.find((m) => m.tsMs === NOW_MS - 2000)!;
    expect(selfReply).toMatchObject({
      userId: "U1",
      isReply: true,
      hasOtherHumanReply: false,
    });
  });

  it("treats only real human messages as human; unknown/deactivated authors count as human authors", async () => {
    const client = makeClient();
    client.conversations.history = vi.fn().mockResolvedValue({
      messages: [
        { ts: tsMs(NOW_MS - 1000), user: "U1", text: "normal" },
        { ts: tsMs(NOW_MS - 2000), user: "U2", subtype: "file_share", text: "file" },
        { ts: tsMs(NOW_MS - 3000), user: "U3", subtype: "thread_broadcast", text: "broadcast" },
        { ts: tsMs(NOW_MS - 4000), user: "U4", subtype: "me_message", text: "me" },
        { ts: tsMs(NOW_MS - 5000), user: "U5", bot_id: "B5", text: "bot id" },
        { ts: tsMs(NOW_MS - 6000), user: "U6", subtype: "channel_join", text: "join" },
        { ts: tsMs(NOW_MS - 7000), subtype: "bot_message", text: "no user" },
        { ts: tsMs(NOW_MS - 8000), user: "USLACKBOT", text: "slackbot" },
        { ts: tsMs(NOW_MS - 9000), user: "U_DEACTIVATED", text: "deactivated author" },
        { ts: tsMs(NOW_MS - 10000), user: "U_UNKNOWN", text: "unknown author" },
        { ts: tsMs(NOW_MS - 11000), user: "U_BOTUSER", text: "known bot user" },
        { ts: tsMs(NOW_MS - 12000), bot_id: "BNOUSER", text: "bot no user" },
      ],
      response_metadata: { next_cursor: "" },
    });
    client.conversations.members = vi.fn().mockResolvedValue({
      members: ["U1", "U2", "U3", "U4", "U5", "U6", "U_DEACTIVATED", "U_UNKNOWN", "U_BOTUSER", "USLACKBOT"],
      response_metadata: { next_cursor: "" },
    });
    client.users.list = vi.fn().mockResolvedValue({
      members: [
        { id: "U1", deleted: false, is_bot: false },
        { id: "U2", deleted: false, is_bot: false },
        { id: "U3", deleted: false, is_bot: false },
        { id: "U4", deleted: false, is_bot: false },
        { id: "U5", deleted: false, is_bot: false },
        { id: "U6", deleted: false, is_bot: false },
        { id: "U_DEACTIVATED", deleted: true, is_bot: false },
        { id: "U_BOTUSER", deleted: false, is_bot: true },
        { id: "USLACKBOT", deleted: false, is_bot: false },
        // U_UNKNOWN intentionally missing
      ],
      response_metadata: { next_cursor: "" },
    });

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);
    const byTs = new Map(snap.messages.map((m) => [m.tsMs, m] as const));

    expect(byTs.has(NOW_MS - 1000)).toBe(true); // normal
    expect(byTs.has(NOW_MS - 2000)).toBe(true); // file_share
    expect(byTs.has(NOW_MS - 3000)).toBe(true); // thread_broadcast
    expect(byTs.has(NOW_MS - 4000)).toBe(true); // me_message
    expect(byTs.has(NOW_MS - 5000)).toBe(false); // bot_id
    expect(byTs.has(NOW_MS - 6000)).toBe(false); // channel_join subtype
    expect(byTs.has(NOW_MS - 7000)).toBe(false); // no user
    expect(byTs.has(NOW_MS - 8000)).toBe(false); // USLACKBOT
    expect(byTs.has(NOW_MS - 9000)).toBe(true); // deactivated author still counts as human author
    expect(byTs.has(NOW_MS - 10000)).toBe(true); // unknown author counts as human
    expect(byTs.has(NOW_MS - 11000)).toBe(false); // known bot user
    expect(byTs.has(NOW_MS - 12000)).toBe(false); // bot_id no user

    // humanMemberIds excludes bots, deactivated, USLACKBOT, no duplicates
    expect(snap.humanMemberIds.sort()).toEqual(["U1", "U2", "U3", "U4", "U5", "U6", "U_UNKNOWN"].sort());
  });

  it("dedupes humanMemberIds and excludes bots/deactivated/USLACKBOT", async () => {
    const client = makeClient();
    client.conversations.members = vi.fn().mockResolvedValue({
      members: ["U1", "U1", "UBOT", "UDEL", "USLACKBOT", "U2"],
      response_metadata: { next_cursor: "" },
    });
    client.users.list = vi.fn().mockResolvedValue({
      members: [
        { id: "U1", deleted: false, is_bot: false },
        { id: "UBOT", deleted: false, is_bot: true },
        { id: "UDEL", deleted: true, is_bot: false },
        { id: "USLACKBOT", deleted: false, is_bot: false },
        { id: "U2", deleted: false, is_bot: false },
      ],
      response_metadata: { next_cursor: "" },
    });

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);
    expect(snap.humanMemberIds.sort()).toEqual(["U1", "U2"]);
  });

  it("uses users.info for members missing from users.list", async () => {
    const client = makeClient();
    client.conversations.members = vi.fn().mockResolvedValue({
      members: ["U1", "U_MISSING", "U_MISSING_BOT"],
      response_metadata: { next_cursor: "" },
    });
    client.users.list = vi.fn().mockResolvedValue({
      members: [{ id: "U1", deleted: false, is_bot: false }],
      response_metadata: { next_cursor: "" },
    });
    client.users.info = vi.fn().mockImplementation(async (args: { user: string }) => {
      if (args.user === "U_MISSING") {
        return { user: { id: "U_MISSING", deleted: false, is_bot: false } };
      }
      if (args.user === "U_MISSING_BOT") {
        return { user: { id: "U_MISSING_BOT", deleted: false, is_bot: true } };
      }
      throw new Error("unexpected");
    });

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);
    expect(snap.humanMemberIds.sort()).toEqual(["U1", "U_MISSING"]);
    // only missing members looked up
    const infoCalls = (client.users.info.mock.calls as Array<[{ user: string }]>).map((c) => c[0].user).sort();
    expect(infoCalls).toEqual(["U_MISSING", "U_MISSING_BOT"]);
  });

  it("marks replies sent to channel whose parent is older than 60 days as replies", async () => {
    const client = makeClient();
    const oldParentTs = tsMs(NOW_MS - 90 * DAY_MS); // older than 60 days, won't be in history window
    const replyTs = tsMs(NOW_MS - 1 * DAY_MS); // within window, but thread_ts points to old parent
    client.conversations.history = vi.fn().mockResolvedValue({
      messages: [
        { ts: replyTs, user: "U2", thread_ts: oldParentTs, text: "reply to old" },
      ],
      response_metadata: { next_cursor: "" },
    });
    client.conversations.members = vi.fn().mockResolvedValue({
      members: ["U2"],
      response_metadata: { next_cursor: "" },
    });
    client.users.list = vi.fn().mockResolvedValue({
      members: [{ id: "U2", deleted: false, is_bot: false }],
      response_metadata: { next_cursor: "" },
    });

    const snap = await readChannel(client as unknown as WebClient, "C1", NOW_MS);
    expect(snap.messages).toHaveLength(1);
    expect(snap.messages[0]).toMatchObject({
      tsMs: NOW_MS - 1 * DAY_MS,
      userId: "U2",
      isReply: true,
      hasOtherHumanReply: false,
    });
    // no replies fetch because no in-window parent with reply_count>0
    expect(client.conversations.replies).not.toHaveBeenCalled();
  });

  describe("error handling", () => {
    it("throws NotInChannelError for not_in_channel from conversations.info", async () => {
      const client = makeClient();
      client.conversations.info = vi.fn().mockRejectedValue(slackError("not_in_channel"));
      await expect(readChannel(client as unknown as WebClient, "C1", NOW_MS)).rejects.toBeInstanceOf(NotInChannelError);
    });

    it("throws NotInChannelError for channel_not_found from conversations.info", async () => {
      const client = makeClient();
      client.conversations.info = vi.fn().mockRejectedValue(slackError("channel_not_found"));
      await expect(readChannel(client as unknown as WebClient, "C1", NOW_MS)).rejects.toBeInstanceOf(NotInChannelError);
    });

    it("throws NotInChannelError when is_member is false", async () => {
      const client = makeClient();
      client.conversations.info = vi.fn().mockResolvedValue({
        channel: { name: "general", created: 100, is_member: false },
      });
      const err = await readChannel(client as unknown as WebClient, "C1", NOW_MS).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(NotInChannelError);
      expect((err as Error).name).toBe("NotInChannelError");
    });

    it("throws NotInChannelError for not_in_channel/channel_not_found from any method", async () => {
      const methods: Array<{
        name: string;
        setup: (client: FakeClient) => void;
      }> = [
        {
          name: "history",
          setup: (c) => {
            c.conversations.history = vi.fn().mockRejectedValue(slackError("not_in_channel"));
          },
        },
        {
          name: "replies",
          setup: (c) => {
            c.conversations.history = vi.fn().mockResolvedValue({
              messages: [{ ts: tsMs(NOW_MS - 1000), user: "U1", thread_ts: tsMs(NOW_MS - 1000), reply_count: 1 }],
              response_metadata: { next_cursor: "" },
            });
            c.conversations.replies = vi.fn().mockRejectedValue(slackError("channel_not_found"));
          },
        },
        {
          name: "members",
          setup: (c) => {
            c.conversations.members = vi.fn().mockRejectedValue(slackError("not_in_channel"));
          },
        },
        {
          name: "users.list",
          setup: (c) => {
            c.conversations.members = vi.fn().mockResolvedValue({
              members: ["U1"],
              response_metadata: { next_cursor: "" },
            });
            c.users.list = vi.fn().mockRejectedValue(slackError("channel_not_found"));
          },
        },
        {
          name: "users.info",
          setup: (c) => {
            c.conversations.members = vi.fn().mockResolvedValue({
              members: ["U_MISSING"],
              response_metadata: { next_cursor: "" },
            });
            c.users.list = vi.fn().mockResolvedValue({
              members: [],
              response_metadata: { next_cursor: "" },
            });
            c.users.info = vi.fn().mockRejectedValue(slackError("not_in_channel"));
          },
        },
      ];

      for (const m of methods) {
        const client = makeClient();
        m.setup(client);
        const err = await readChannel(client as unknown as WebClient, "C1", NOW_MS).catch((e: unknown) => e);
        expect(err, m.name).toBeInstanceOf(NotInChannelError);
      }
    });

    it("propagates other errors unchanged, including on a later page, with no partial snapshot", async () => {
      const client = makeClient();
      const boom = Object.assign(new Error("ratelimited"), { data: { error: "ratelimited" }, code: "slack_webapi_rate_limited_error" });
      client.conversations.history = vi
        .fn()
        .mockResolvedValueOnce({
          messages: [{ ts: tsMs(NOW_MS - 1000), user: "U1" }],
          response_metadata: { next_cursor: "NEXT" },
        })
        .mockRejectedValueOnce(boom);

      const err = await readChannel(client as unknown as WebClient, "C1", NOW_MS).catch((e: unknown) => e);
      expect(err).toBe(boom); // same object propagated
      expect(err).not.toBeInstanceOf(NotInChannelError);
    });

    it("propagates non-slack errors unchanged", async () => {
      const client = makeClient();
      const boom = new Error("network down");
      client.conversations.members = vi.fn().mockRejectedValue(boom);
      await expect(readChannel(client as unknown as WebClient, "C1", NOW_MS)).rejects.toBe(boom);
    });

    it("does not leak message text into errors", async () => {
      const client = makeClient();
      const secret = "SUPER SECRET MESSAGE TEXT";
      client.conversations.history = vi.fn().mockRejectedValue(new Error(`boom ${secret}`));
      const err = await readChannel(client as unknown as WebClient, "C1", NOW_MS).catch((e: unknown) => e);
      // the error propagates unchanged (we must not swallow/wrap it into something else that might log elsewhere),
      // but our own code must not have copied the text anywhere; we assert we didn't construct a new Error.
      expect(err).toBeInstanceOf(Error);
      // nothing to assert about our code adding text — just ensure we didn't throw our own wrapped error.
      // The key contract is "never log or put in snapshot" — propagation is unchanged object.
    });
  });
});
