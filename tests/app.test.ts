import { describe, expect, it, vi } from "bun:test";
import { createHandler, renderReport, type HandlerDeps } from "../src/app.js";
import { formatReport } from "../src/format.js";
import { buildReport } from "../src/measure.js";
import type { ChannelSnapshot, DailySetting, Report } from "../src/types.js";

const READING_PROGRESS_REPLY =
  "sniffing the wind... busy channels can take a few minutes.";
const DAILY_SET_PROGRESS_REPLY =
  "checking i can feel the wind here... busy channels can take a few minutes.";

function snapshot(): ChannelSnapshot {
  const nowMs = 10_000 * 86_400_000;
  const ts = nowMs - 2 * 86_400_000;
  return {
    channelName: "random",
    createdMs: 0,
    nowMs,
    messageTimesMs: [ts],
    lastActivityMs: ts,
  };
}

function busySnapshot(): ChannelSnapshot {
  const nowMs = Date.UTC(2026, 2, 15, 14, 0, 0);
  const base = Date.UTC(2026, 2, 15, 6, 30, 0);
  const messageTimesMs = Array.from({ length: 5 }, (_, i) => base + i * 60_000);
  return {
    channelName: "random",
    createdMs: 0,
    nowMs,
    messageTimesMs,
    lastActivityMs: messageTimesMs[messageTimesMs.length - 1],
  };
}

function makeDeps(overrides: Partial<HandlerDeps> = {}): HandlerDeps & {
  storeData: Map<string, DailySetting>;
  posts: { channelId: string; text: string }[];
  errors: { channelId: string; error: unknown }[];
} {
  const storeData = new Map<string, DailySetting>();
  const posts: { channelId: string; text: string }[] = [];
  const errors: { channelId: string; error: unknown }[] = [];
  return {
    storeData,
    posts,
    errors,
    readChannel: vi.fn(async () => snapshot()),
    getTimeZone: vi.fn(async () => "America/New_York"),
    postMessage: vi.fn(async (channelId: string, text: string) => {
      posts.push({ channelId, text });
    }),
    isNotInChannel: (err: unknown) =>
      err instanceof Error && err.message === "not_in_channel",
    store: {
      get: (channelId: string) => {
        const v = storeData.get(channelId);
        return v ? { ...v } : undefined;
      },
      set: vi.fn(async (setting: DailySetting) => {
        storeData.set(setting.channelId, { ...setting });
      }),
      remove: vi.fn(async (channelId: string) => {
        storeData.delete(channelId);
      }),
    },
    now: () => Date.UTC(2026, 2, 15, 14, 0, 0), // 2026-03-15T14:00:00Z
    logError: (channelId: string, error: unknown) => {
      errors.push({ channelId, error });
    },
    ...overrides,
  };
}

function makeInput(overrides: Partial<{ text: string; channelId: string; userId: string }> = {}) {
  const replies: string[] = [];
  const pickerCalls: string[] = [];
  return {
    input: {
      text: "",
      channelId: "C123",
      userId: "U1",
      reply: vi.fn(async (text: string) => {
        replies.push(text);
      }),
      replyPicker: vi.fn(async (initialTime: string) => {
        pickerCalls.push(initialTime);
      }),
      ...overrides,
    },
    replies,
    pickerCalls,
  };
}

describe("createHandler", () => {
  it("check reads channel and replies with the report", async () => {
    const deps = makeDeps();
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "" });

    await handler(input);

    expect(deps.readChannel).toHaveBeenCalledWith("C123");
    expect(replies).toHaveLength(2);
    expect(replies[0]).toBe(READING_PROGRESS_REPLY);
    expect(replies[1]).toContain("#random");
    expect(replies[1]).toContain("deadness");
    expect(deps.postMessage).not.toHaveBeenCalled();
  });

  it("share reads channel and posts report (only progress reply, no final private reply)", async () => {
    const deps = makeDeps();
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "share" });

    await handler(input);

    expect(deps.readChannel).toHaveBeenCalledWith("C123");
    expect(deps.postMessage).toHaveBeenCalledTimes(1);
    expect(deps.posts[0].channelId).toBe("C123");
    expect(deps.posts[0].text).toContain("#random");
    expect(replies).toEqual([READING_PROGRESS_REPLY]);
  });

  it("check uses the caller's timezone", async () => {
    const deps = makeDeps({
      readChannel: vi.fn(async () => busySnapshot()),
      getTimeZone: vi.fn(async () => "Asia/Shanghai"),
    });
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "" });

    await handler(input);

    expect(deps.getTimeZone).toHaveBeenCalledWith("U1");
    expect(replies).toHaveLength(2);
    expect(replies[0]).toBe(READING_PROGRESS_REPLY);
    expect(replies[1]).toContain("busiest time         12:00-15:00 (Asia/Shanghai)");
    expect(replies[1]).toContain("7 hours ago (mar 15, 14:34)");
  });

  it("share uses the caller's timezone", async () => {
    const deps = makeDeps({
      readChannel: vi.fn(async () => busySnapshot()),
      getTimeZone: vi.fn(async () => "Asia/Shanghai"),
    });
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "share" });

    await handler(input);

    expect(deps.getTimeZone).toHaveBeenCalledWith("U1");
    expect(deps.postMessage).toHaveBeenCalledTimes(1);
    expect(deps.posts[0].text).toContain("busiest time         12:00-15:00 (Asia/Shanghai)");
    expect(deps.posts[0].text).toContain("7 hours ago (mar 15, 14:34)");
    expect(replies).toEqual([READING_PROGRESS_REPLY]);
  });

  it("check falls back to UTC and still replies when the timezone lookup fails", async () => {
    const tzError = new Error("tz boom");
    const deps = makeDeps({
      readChannel: vi.fn(async () => busySnapshot()),
      getTimeZone: vi.fn(async () => {
        throw tzError;
      }),
    });
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "" });

    await handler(input);

    expect(deps.getTimeZone).toHaveBeenCalledWith("U1");
    expect(replies).toHaveLength(2);
    expect(replies[0]).toBe(READING_PROGRESS_REPLY);
    expect(replies[1]).toContain("#random");
    expect(replies[1]).toContain("busiest time         04:00-07:00 (UTC)");
    expect(replies[1]).toContain("7 hours ago (mar 15, 06:34)");
    expect(deps.errors).toEqual([{ channelId: "C123", error: tzError }]);
  });

  it("share falls back to UTC and still posts when the timezone lookup fails", async () => {
    const tzError = new Error("tz boom");
    const deps = makeDeps({
      readChannel: vi.fn(async () => busySnapshot()),
      getTimeZone: vi.fn(async () => {
        throw tzError;
      }),
    });
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "share" });

    await handler(input);

    expect(deps.getTimeZone).toHaveBeenCalledWith("U1");
    expect(deps.postMessage).toHaveBeenCalledTimes(1);
    expect(deps.posts[0].text).toContain("#random");
    expect(deps.posts[0].text).toContain("busiest time         04:00-07:00 (UTC)");
    expect(deps.posts[0].text).toContain("7 hours ago (mar 15, 06:34)");
    expect(replies).toEqual([READING_PROGRESS_REPLY]);
    expect(deps.errors).toEqual([{ channelId: "C123", error: tzError }]);
  });

  it("help replies with HELP_TEXT", async () => {
    const deps = makeDeps();
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "help" });

    await handler(input);

    expect(replies).toHaveLength(1);
    expect(replies[0]).toContain("/windwatcher");
    expect(replies[0]).toContain("on 09:00");
    expect(deps.readChannel).not.toHaveBeenCalled();
  });

  it("daily-show replies off when no setting", async () => {
    const deps = makeDeps();
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "daily" });

    await handler(input);

    expect(replies).toEqual([
      "daily report is off. quiet skies for now. run /windwatcher on to turn it on.",
    ]);
  });

  it("daily-show replies on when setting exists", async () => {
    const deps = makeDeps();
    deps.storeData.set("C123", {
      channelId: "C123",
      time: "09:00",
      timeZone: "America/New_York",
      lastPostedDate: null,
    });
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "daily" });

    await handler(input);

    expect(replies).toEqual([
      "daily report is on: 09:00 (America/New_York). i'm watching the clouds.",
    ]);
  });

  it("daily-off removes setting and replies", async () => {
    const deps = makeDeps();
    deps.storeData.set("C123", {
      channelId: "C123",
      time: "09:00",
      timeZone: "America/New_York",
      lastPostedDate: null,
    });
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "daily off" });

    await handler(input);

    expect(deps.store.remove).toHaveBeenCalledWith("C123");
    expect(deps.storeData.has("C123")).toBe(false);
    expect(replies).toEqual(["daily report is off. the wind is resting."]);
  });

  it("on with no setting offers 09:00 and does not change the store", async () => {
    const deps = makeDeps();
    const handler = createHandler(deps);
    const { input, replies, pickerCalls } = makeInput({ text: "on" });

    await handler(input);

    expect(pickerCalls).toEqual(["09:00"]);
    expect(replies).toHaveLength(0);
    expect(deps.store.set).not.toHaveBeenCalled();
    expect((deps.store.remove as any).mock?.calls?.length ?? 0).toBe(0);
    expect(deps.storeData.size).toBe(0);
    expect(deps.readChannel).not.toHaveBeenCalled();
  });

  it("on with a stored 17:30 offers 17:30", async () => {
    const deps = makeDeps();
    deps.storeData.set("C123", {
      channelId: "C123",
      time: "17:30",
      timeZone: "America/New_York",
      lastPostedDate: "2026-03-15",
    });
    const handler = createHandler(deps);
    const { input, replies, pickerCalls } = makeInput({ text: "on" });

    await handler(input);

    expect(pickerCalls).toEqual(["17:30"]);
    expect(replies).toHaveLength(0);
    expect(deps.store.set).not.toHaveBeenCalled();
    expect(deps.readChannel).not.toHaveBeenCalled();
  });

  it("a replyPicker failure is logged and gives the generic error reply", async () => {
    const boom = new Error("picker boom");
    const deps = makeDeps();
    const handler = createHandler(deps);
    const replies: string[] = [];
    const input = {
      text: "on",
      channelId: "C123",
      userId: "U1",
      reply: vi.fn(async (text: string) => {
        replies.push(text);
      }),
      replyPicker: vi.fn(async () => {
        throw boom;
      }),
    };

    await handler(input);

    expect(deps.errors).toEqual([{ channelId: "C123", error: boom }]);
    expect(replies).toEqual(["the wind knocked my notes away. try again in a minute."]);
  });

  it("daily-set saves and replies starting tomorrow when time already passed today", async () => {
    // now is 2026-03-15T14:00:00Z, in America/New_York that's 10:00 EDT (UTC-4 in March after DST)
    // setting 09:00 is before 10:00 local -> starts tomorrow
    const deps = makeDeps({ now: () => Date.UTC(2026, 2, 15, 14, 0, 0) });
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "daily 09:00" });

    await handler(input);

    expect(deps.readChannel).toHaveBeenCalledWith("C123");
    expect(deps.getTimeZone).toHaveBeenCalledWith("U1");
    expect(deps.store.set).toHaveBeenCalledTimes(1);
    const saved = deps.storeData.get("C123");
    expect(saved).toEqual({
      channelId: "C123",
      time: "09:00",
      timeZone: "America/New_York",
      lastPostedDate: "2026-03-15",
    });
    expect(replies).toEqual([
      DAILY_SET_PROGRESS_REPLY,
      "daily report set for 09:00 (America/New_York), starting tomorrow. i'll go warm up my weather vane.",
    ]);
  });

  it("daily-set saves and replies starting today when time is still ahead", async () => {
    // now is 2026-03-15T12:00:00Z, in America/New_York that's 08:00 EDT
    // setting 09:00 is after 08:00 local -> starts today
    const deps = makeDeps({ now: () => Date.UTC(2026, 2, 15, 12, 0, 0) });
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "daily 09:00" });

    await handler(input);

    const saved = deps.storeData.get("C123");
    expect(saved).toEqual({
      channelId: "C123",
      time: "09:00",
      timeZone: "America/New_York",
      lastPostedDate: null,
    });
    expect(replies).toEqual([
      DAILY_SET_PROGRESS_REPLY,
      "daily report set for 09:00 (America/New_York), starting today. i'll go warm up my weather vane.",
    ]);
  });

  it("daily-set uses the stored setting at that moment (existing posted today keeps tomorrow)", async () => {
    // 08:00 local, but existing already posted today -> newSetting should mark today => starts tomorrow
    const deps = makeDeps({ now: () => Date.UTC(2026, 2, 15, 12, 0, 0) });
    deps.storeData.set("C123", {
      channelId: "C123",
      time: "08:30",
      timeZone: "America/New_York",
      lastPostedDate: "2026-03-15",
    });
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "daily 09:00" });

    await handler(input);

    const saved = deps.storeData.get("C123");
    expect(saved?.lastPostedDate).toBe("2026-03-15");
    expect(replies).toEqual([
      DAILY_SET_PROGRESS_REPLY,
      "daily report set for 09:00 (America/New_York), starting tomorrow. i'll go warm up my weather vane.",
    ]);
  });

  it("saves nothing when readChannel fails during daily-set", async () => {
    const deps = makeDeps({
      readChannel: vi.fn(async () => {
        throw new Error("boom");
      }),
    });
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "daily 09:00" });

    await handler(input);

    expect(deps.store.set).not.toHaveBeenCalled();
    expect(deps.getTimeZone).not.toHaveBeenCalled();
    expect(deps.storeData.size).toBe(0);
    expect(replies).toEqual([
      DAILY_SET_PROGRESS_REPLY,
      "the wind knocked my notes away. try again in a minute.",
    ]);
  });

  it("saves nothing when getTimeZone fails during daily-set", async () => {
    const deps = makeDeps({
      getTimeZone: vi.fn(async () => {
        throw new Error("tz boom");
      }),
    });
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "daily 09:00" });

    await handler(input);

    expect(deps.readChannel).toHaveBeenCalledWith("C123");
    expect(deps.store.set).not.toHaveBeenCalled();
    expect(deps.storeData.size).toBe(0);
    expect(replies).toEqual([
      DAILY_SET_PROGRESS_REPLY,
      "the wind knocked my notes away. try again in a minute.",
    ]);
  });

  it("replies failure when save fails during daily-set (nothing saved)", async () => {
    const set = vi.fn(async () => {
      throw new Error("disk full");
    });
    const deps = makeDeps();
    deps.store.set = set;
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "daily 09:00" });

    await handler(input);

    expect(set).toHaveBeenCalledTimes(1);
    expect(replies).toEqual([
      DAILY_SET_PROGRESS_REPLY,
      "the wind knocked my notes away. try again in a minute.",
    ]);
    expect(deps.errors).toHaveLength(1);
    expect(deps.errors[0].channelId).toBe("C123");
  });

  it("NotInChannel error replies with invite message (check)", async () => {
    const deps = makeDeps({
      readChannel: vi.fn(async () => {
        throw new Error("not_in_channel");
      }),
    });
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "check" });

    await handler(input);

    expect(replies).toEqual([
      READING_PROGRESS_REPLY,
      "my wind sensors can't reach this channel yet. run /invite @windwatcher and try again.",
    ]);
    expect(deps.errors).toHaveLength(0);
  });

  it("NotInChannel error replies with invite message (daily-set readChannel)", async () => {
    const deps = makeDeps({
      readChannel: vi.fn(async () => {
        throw new Error("not_in_channel");
      }),
    });
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "daily 09:00" });

    await handler(input);

    expect(replies).toEqual([
      DAILY_SET_PROGRESS_REPLY,
      "my wind sensors can't reach this channel yet. run /invite @windwatcher and try again.",
    ]);
    expect(deps.store.set).not.toHaveBeenCalled();
  });

  it("other error logs and replies generic failure", async () => {
    const boom = new Error("boom");
    const deps = makeDeps({
      readChannel: vi.fn(async () => {
        throw boom;
      }),
    });
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "" });

    await handler(input);

    expect(deps.errors).toEqual([{ channelId: "C123", error: boom }]);
    expect(replies).toEqual([
      READING_PROGRESS_REPLY,
      "the wind knocked my notes away. try again in a minute.",
    ]);
  });

  it("share: failing postMessage logs and replies generic failure", async () => {
    const boom = new Error("post failed");
    const deps = makeDeps({
      postMessage: vi.fn(async () => {
        throw boom;
      }),
    });
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "share" });

    await handler(input);

    expect(deps.errors).toEqual([{ channelId: "C123", error: boom }]);
    expect(replies).toEqual([
      READING_PROGRESS_REPLY,
      "the wind knocked my notes away. try again in a minute.",
    ]);
  });

  it("share: NotInChannel on postMessage replies invite message", async () => {
    const deps = makeDeps({
      postMessage: vi.fn(async () => {
        throw new Error("not_in_channel");
      }),
    });
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "share" });

    await handler(input);

    expect(replies).toEqual([
      READING_PROGRESS_REPLY,
      "my wind sensors can't reach this channel yet. run /invite @windwatcher and try again.",
    ]);
  });

  it("handler never rejects when reply fails (logs and stops)", async () => {
    const replyErr = new Error("reply failed");
    const deps = makeDeps();
    const handler = createHandler(deps);
    const input = {
      text: "help",
      channelId: "C123",
      userId: "U1",
      reply: vi.fn(async () => {
        throw replyErr;
      }),
      replyPicker: vi.fn(async () => {}),
    };

    await expect(handler(input)).resolves.toBeUndefined();
    expect(deps.errors).toEqual([{ channelId: "C123", error: replyErr }]);
  });

  it("handler never rejects when reply fails after a command error", async () => {
    const boom = new Error("boom");
    const replyErr = new Error("reply failed");
    const deps = makeDeps({
      readChannel: vi.fn(async () => {
        throw boom;
      }),
    });
    const handler = createHandler(deps);
    const input = {
      text: "check",
      channelId: "C123",
      userId: "U1",
      reply: vi.fn(async () => {
        throw replyErr;
      }),
      replyPicker: vi.fn(async () => {}),
    };

    await expect(handler(input)).resolves.toBeUndefined();
    // logError called for the progress reply failure, the original error, then the error reply failure
    expect(deps.errors).toEqual([
      { channelId: "C123", error: replyErr },
      { channelId: "C123", error: boom },
      { channelId: "C123", error: replyErr },
    ]);
  });

  it("handler never rejects on unexpected thrown non-error", async () => {
    const deps = makeDeps({
      readChannel: vi.fn(async () => {
        throw "string boom";
      }),
    });
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "" });

    await expect(handler(input)).resolves.toBeUndefined();
    expect(replies).toEqual([
      READING_PROGRESS_REPLY,
      "the wind knocked my notes away. try again in a minute.",
    ]);
    expect(deps.errors[0].channelId).toBe("C123");
  });

  it("check sends the progress reply before readChannel", async () => {
    const order: string[] = [];
    const deps = makeDeps({
      readChannel: vi.fn(async () => {
        order.push("readChannel");
        return snapshot();
      }),
    });
    const handler = createHandler(deps);
    const { input } = makeInput({ text: "check" });
    const originalReply = input.reply;
    input.reply = vi.fn(async (text: string) => {
      order.push(`reply:${text}`);
      await originalReply(text);
    });

    await handler(input);

    expect(order[0]).toBe(`reply:${READING_PROGRESS_REPLY}`);
    expect(order[1]).toBe("readChannel");
  });

  it("share sends the progress reply before readChannel", async () => {
    const order: string[] = [];
    const deps = makeDeps({
      readChannel: vi.fn(async () => {
        order.push("readChannel");
        return snapshot();
      }),
    });
    const handler = createHandler(deps);
    const { input } = makeInput({ text: "share" });
    const originalReply = input.reply;
    input.reply = vi.fn(async (text: string) => {
      order.push(`reply:${text}`);
      await originalReply(text);
    });

    await handler(input);

    expect(order[0]).toBe(`reply:${READING_PROGRESS_REPLY}`);
    expect(order[1]).toBe("readChannel");
  });

  it("daily-set sends the progress reply before readChannel", async () => {
    const order: string[] = [];
    const deps = makeDeps({
      readChannel: vi.fn(async () => {
        order.push("readChannel");
        return snapshot();
      }),
    });
    const handler = createHandler(deps);
    const { input } = makeInput({ text: "daily 09:00" });
    const originalReply = input.reply;
    input.reply = vi.fn(async (text: string) => {
      order.push(`reply:${text}`);
      await originalReply(text);
    });

    await handler(input);

    expect(order[0]).toBe(`reply:${DAILY_SET_PROGRESS_REPLY}`);
    expect(order[1]).toBe("readChannel");
  });

  it("a failed progress reply is logged and check still sends the report", async () => {
    const progressErr = new Error("progress reply failed");
    const deps = makeDeps();
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "" });
    let call = 0;
    input.reply = vi.fn(async (text: string) => {
      call += 1;
      if (call === 1) throw progressErr;
      replies.push(text);
    });

    await handler(input);

    expect(deps.readChannel).toHaveBeenCalledWith("C123");
    expect(deps.errors).toEqual([{ channelId: "C123", error: progressErr }]);
    expect(replies).toHaveLength(1);
    expect(replies[0]).toContain("#random");
    expect(replies[0]).toContain("deadness");
  });

  it("a failed progress reply is logged and share still posts the report", async () => {
    const progressErr = new Error("progress reply failed");
    const deps = makeDeps();
    const handler = createHandler(deps);
    const { input } = makeInput({ text: "share" });
    input.reply = vi.fn(async () => {
      throw progressErr;
    });

    await handler(input);

    expect(deps.readChannel).toHaveBeenCalledWith("C123");
    expect(deps.postMessage).toHaveBeenCalledTimes(1);
    expect(deps.posts[0].channelId).toBe("C123");
    expect(deps.posts[0].text).toContain("#random");
    expect(deps.errors).toEqual([{ channelId: "C123", error: progressErr }]);
  });

  it("a failed progress reply is logged and daily-set still saves and replies", async () => {
    const progressErr = new Error("progress reply failed");
    const deps = makeDeps();
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "daily 09:00" });
    let call = 0;
    input.reply = vi.fn(async (text: string) => {
      call += 1;
      if (call === 1) throw progressErr;
      replies.push(text);
    });

    await handler(input);

    expect(deps.readChannel).toHaveBeenCalledWith("C123");
    expect(deps.store.set).toHaveBeenCalledTimes(1);
    expect(deps.errors).toEqual([{ channelId: "C123", error: progressErr }]);
    expect(replies).toEqual([
      "daily report set for 09:00 (America/New_York), starting tomorrow. i'll go warm up my weather vane.",
    ]);
  });

  it("help, daily-show, daily-off and daily-pick send no progress reply", async () => {
    const cases = [
      { text: "help", expectedReplies: 1 },
      { text: "daily", expectedReplies: 1 },
      { text: "daily off", expectedReplies: 1 },
      { text: "on", expectedReplies: 0 },
    ];
    for (const { text, expectedReplies } of cases) {
      const deps = makeDeps();
      const handler = createHandler(deps);
      const { input, replies } = makeInput({ text });

      await handler(input);

      expect(replies).toHaveLength(expectedReplies);
      expect(replies).not.toContain(READING_PROGRESS_REPLY);
      expect(replies).not.toContain(DAILY_SET_PROGRESS_REPLY);
      expect(deps.readChannel).not.toHaveBeenCalled();
    }
  });

  it("check uses the describer description in place of the quip", async () => {
    const describeReport = vi.fn(async (_report: Report) => "a custom gemini wind report.");
    const deps = makeDeps({ describeReport });
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "" });

    await handler(input);

    expect(describeReport).toHaveBeenCalledTimes(1);
    expect(describeReport.mock.calls[0][0]).toMatchObject({
      channelName: "random",
    });
    expect(replies).toHaveLength(2);
    expect(replies[1].split("\n")[2]).toBe("a custom gemini wind report.");
    expect(replies[1]).toContain("#random");
    expect(replies[1]).toContain("deadness");
    expect(replies[1]).toContain("last message         2 days ago");
  });

  it("share uses the describer description in place of the quip", async () => {
    const deps = makeDeps({
      describeReport: vi.fn(async () => "a custom share forecast."),
    });
    const handler = createHandler(deps);
    const { input } = makeInput({ text: "share" });

    await handler(input);

    expect(deps.postMessage).toHaveBeenCalledTimes(1);
    expect(deps.posts[0].text.split("\n")[2]).toBe("a custom share forecast.");
  });

  it("check falls back to the built-in quip when describer returns null", async () => {
    const expected = formatReport(buildReport(snapshot(), "America/New_York"));
    const deps = makeDeps({ describeReport: vi.fn(async () => null) });
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "" });

    await handler(input);

    expect(replies).toEqual([READING_PROGRESS_REPLY, expected]);
    expect(deps.errors).toEqual([]);
  });

  it("check still replies with the fallback quip when the describer throws", async () => {
    const boom = new Error("gemini boom");
    const expected = formatReport(buildReport(snapshot(), "America/New_York"));
    const deps = makeDeps({
      describeReport: vi.fn(async () => {
        throw boom;
      }),
    });
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "" });

    await handler(input);

    expect(replies).toEqual([READING_PROGRESS_REPLY, expected]);
    expect(deps.errors).toEqual([{ channelId: "C123", error: boom }]);
  });

  it("share still posts with the fallback quip when the describer throws", async () => {
    const boom = new Error("gemini boom");
    const expected = formatReport(buildReport(snapshot(), "America/New_York"));
    const deps = makeDeps({
      describeReport: vi.fn(async () => {
        throw boom;
      }),
    });
    const handler = createHandler(deps);
    const { input } = makeInput({ text: "share" });

    await handler(input);

    expect(deps.postMessage).toHaveBeenCalledTimes(1);
    expect(deps.posts[0].text).toBe(expected);
    expect(deps.errors).toEqual([{ channelId: "C123", error: boom }]);
    expect(deps.posts[0].text.split("\n")[2]).not.toBe("gemini boom");
  });
});

describe("renderReport", () => {
  const report = () => buildReport(snapshot(), "America/New_York");

  it("renders with the description when present and with the built-in quip otherwise", async () => {
    expect(await renderReport(report(), async () => "a windy forecast.", () => {})).toBe(
      formatReport(report(), "a windy forecast."),
    );
    expect(await renderReport(report(), async () => null, () => {})).toBe(
      formatReport(report()),
    );
    expect(await renderReport(report(), undefined, () => {})).toBe(
      formatReport(report()),
    );
  });

  it("falls back and logs when the describer throws", async () => {
    const boom = new Error("boom");
    const logged: unknown[] = [];

    const text = await renderReport(
      report(),
      async () => {
        throw boom;
      },
      (error) => logged.push(error),
    );

    expect(text).toBe(formatReport(report()));
    expect(logged).toEqual([boom]);
  });
});
