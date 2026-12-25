import { describe, expect, it, vi } from "bun:test";
import { createHandler, type HandlerDeps } from "../src/app.js";
import type { ChannelSnapshot, DailySetting } from "../src/types.js";

function snapshot(): ChannelSnapshot {
  return {
    channelName: "random",
    createdMs: 0,
    nowMs: 10_000 * 86_400_000,
    humanMemberIds: ["u1", "u2"],
    messages: [
      {
        tsMs: 10_000 * 86_400_000 - 2 * 86_400_000,
        userId: "u1",
        isReply: false,
        hasOtherHumanReply: false,
      },
    ],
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
    expect(replies).toHaveLength(1);
    expect(replies[0]).toContain("#random");
    expect(replies[0]).toContain("deadness");
    expect(deps.postMessage).not.toHaveBeenCalled();
  });

  it("share reads channel and posts report (no private reply on success)", async () => {
    const deps = makeDeps();
    const handler = createHandler(deps);
    const { input, replies } = makeInput({ text: "share" });

    await handler(input);

    expect(deps.readChannel).toHaveBeenCalledWith("C123");
    expect(deps.postMessage).toHaveBeenCalledTimes(1);
    expect(deps.posts[0].channelId).toBe("C123");
    expect(deps.posts[0].text).toContain("#random");
    expect(replies).toHaveLength(0);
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
    expect(replies).toEqual(["the wind knocked my notes away. try again in a minute."]);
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
    expect(replies).toEqual(["the wind knocked my notes away. try again in a minute."]);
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
    expect(replies).toEqual(["the wind knocked my notes away. try again in a minute."]);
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
    expect(replies).toEqual(["the wind knocked my notes away. try again in a minute."]);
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
    expect(replies).toEqual(["the wind knocked my notes away. try again in a minute."]);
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
    // logError called for the original error, then for the reply failure
    expect(deps.errors.length).toBe(2);
    expect(deps.errors[0]).toEqual({ channelId: "C123", error: boom });
    expect(deps.errors[1]).toEqual({ channelId: "C123", error: replyErr });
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
    expect(replies).toEqual(["the wind knocked my notes away. try again in a minute."]);
    expect(deps.errors[0].channelId).toBe("C123");
  });
});
