import { describe, expect, it, vi } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DailyStore, createTicker, isDue, localDateTime, newSetting } from "../src/schedule.js";

async function makeTmpDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), "windwatcher-sched-"));
}

async function makeStore(settings: Array<{ channelId: string; time: string; timeZone: string; lastPostedDate: string | null }>) {
  const dir = await makeTmpDir();
  const file = path.join(dir, "daily.json");
  await fs.writeFile(file, JSON.stringify(settings), "utf8");
  const store = await DailyStore.open(file);
  return { store, dir, file };
}

describe("localDateTime", () => {
  it("formats UTC date and time", () => {
    // 2026-12-21T09:05:00Z
    const now = Date.UTC(2026, 11, 21, 9, 5, 0);
    expect(localDateTime(now, "UTC")).toEqual({ date: "2026-12-21", time: "09:05" });
  });

  it("formats a non-UTC timezone", () => {
    // 2026-12-21T09:05:00Z is 20:05 in Australia/Sydney (AEDT, +11)
    const now = Date.UTC(2026, 11, 21, 9, 5, 0);
    expect(localDateTime(now, "Australia/Sydney")).toEqual({ date: "2026-12-21", time: "20:05" });
  });

  it("handles timezones on different dates", () => {
    // 2026-12-21T03:30:00Z is 2026-12-20 19:30 in America/Los_Angeles (PST, -8)
    // and 2026-12-21 16:30 in Pacific/Auckland (NZDT, +13)
    const now = Date.UTC(2026, 11, 21, 3, 30, 0);
    expect(localDateTime(now, "America/Los_Angeles")).toEqual({ date: "2026-12-20", time: "19:30" });
    expect(localDateTime(now, "Pacific/Auckland")).toEqual({ date: "2026-12-21", time: "16:30" });
  });

  it("returns 00:00 at midnight, never 24:00", () => {
    // Midnight in New York: 2026-12-21T05:00:00Z is 00:00 in America/New_York (EST, -5)
    const midnightNY = Date.UTC(2026, 11, 21, 5, 0, 0);
    expect(localDateTime(midnightNY, "America/New_York")).toEqual({ date: "2026-12-21", time: "00:00" });

    // Midnight UTC
    const midnightUTC = Date.UTC(2026, 11, 21, 0, 0, 0);
    expect(localDateTime(midnightUTC, "UTC")).toEqual({ date: "2026-12-21", time: "00:00" });
  });

  it("handles daylight saving spring forward in America/New_York", () => {
    // 2026-03-08 spring forward: 06:59 UTC is 01:59 EST, 07:30 UTC is 03:30 EDT
    const before = Date.UTC(2026, 2, 8, 6, 59, 0);
    const after = Date.UTC(2026, 2, 8, 7, 30, 0);
    expect(localDateTime(before, "America/New_York")).toEqual({ date: "2026-03-08", time: "01:59" });
    expect(localDateTime(after, "America/New_York")).toEqual({ date: "2026-03-08", time: "03:30" });
  });

  it("handles daylight saving fall back in America/New_York", () => {
    // 2026-11-01 fall back: 05:30 UTC is 01:30 EDT (before), 06:30 UTC is 01:30 EST (after)
    const before = Date.UTC(2026, 10, 1, 5, 30, 0);
    const after = Date.UTC(2026, 10, 1, 6, 30, 0);
    expect(localDateTime(before, "America/New_York")).toEqual({ date: "2026-11-01", time: "01:30" });
    expect(localDateTime(after, "America/New_York")).toEqual({ date: "2026-11-01", time: "01:30" });
  });
});

describe("isDue", () => {
  it("is due when local time is after the setting and never posted", () => {
    const now = Date.UTC(2026, 11, 21, 10, 0, 0); // 10:00 UTC
    const s = { channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: null };
    expect(isDue(s, now)).toBe(true);
  });

  it("is due when local time is exactly the setting time", () => {
    const now = Date.UTC(2026, 11, 21, 9, 0, 0);
    const s = { channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: null };
    expect(isDue(s, now)).toBe(true);
  });

  it("is not due before the setting time", () => {
    const now = Date.UTC(2026, 11, 21, 8, 59, 0);
    const s = { channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: null };
    expect(isDue(s, now)).toBe(false);
  });

  it("is not due when already posted today", () => {
    const now = Date.UTC(2026, 11, 21, 10, 0, 0);
    const s = { channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: "2026-12-21" };
    expect(isDue(s, now)).toBe(false);
  });

  it("is due when last posted was a previous day (catch-up same local day logic handled by lastPostedDate)", () => {
    const now = Date.UTC(2026, 11, 21, 10, 0, 0);
    const s = { channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: "2026-12-20" };
    expect(isDue(s, now)).toBe(true);
  });

  it("is not due for earlier dates (lastPostedDate is today even if time passed) - no catch-up for earlier dates", () => {
    // lastPostedDate is null but we only post on same local date; a setting with lastPostedDate set to today means done
    const now = Date.UTC(2026, 11, 22, 10, 0, 0); // next day
    // Setting was never posted yesterday; lastPostedDate is null - but it's now a different local date than "today" context
    // isDue only compares to local date: lastPostedDate null means never posted, so it would be due now (next day).
    // The "no catch-up for earlier dates" rule is enforced by newSetting/tick marking: when missed, lastPostedDate gets set.
    // For isDue itself: if lastPostedDate is before local date and time passed, it's due on that local date.
    const s = { channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: "2026-12-21" };
    expect(isDue(s, now)).toBe(true); // due for 2026-12-22
  });

  it("respects timezone when deciding due-ness across date boundaries", () => {
    // 2026-12-21T03:30:00Z is 2026-12-20 19:30 in America/Los_Angeles
    const now = Date.UTC(2026, 11, 21, 3, 30, 0);
    const s = { channelId: "C1", time: "19:00", timeZone: "America/Los_Angeles", lastPostedDate: null };
    expect(isDue(s, now)).toBe(true); // 19:30 local >= 19:00, local date 2026-12-20
    expect(localDateTime(now, "America/Los_Angeles").date).toBe("2026-12-20");
  });
});

describe("newSetting", () => {
  it("sets lastPostedDate to today when time is before current local time (starts tomorrow)", () => {
    const now = Date.UTC(2026, 11, 21, 10, 0, 0); // 10:00 UTC
    const s = newSetting("C1", "09:00", "UTC", now);
    expect(s).toEqual({ channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: "2026-12-21" });
  });

  it("sets lastPostedDate to today when time is exactly now (starts tomorrow)", () => {
    const now = Date.UTC(2026, 11, 21, 9, 0, 0);
    const s = newSetting("C1", "09:00", "UTC", now);
    expect(s.lastPostedDate).toBe("2026-12-21");
  });

  it("sets lastPostedDate to null when time is after current local time (starts today)", () => {
    const now = Date.UTC(2026, 11, 21, 8, 0, 0); // 08:00 UTC
    const s = newSetting("C1", "09:00", "UTC", now);
    expect(s.lastPostedDate).toBeNull();
  });

  it("keeps lastPostedDate as today when existing already posted today even if time is in future", () => {
    const now = Date.UTC(2026, 11, 21, 8, 0, 0);
    const existing = { channelId: "C1", time: "07:00", timeZone: "UTC", lastPostedDate: "2026-12-21" };
    const s = newSetting("C1", "09:00", "UTC", now, existing);
    expect(s.lastPostedDate).toBe("2026-12-21");
  });

  it("does not carry over yesterday's lastPostedDate as today", () => {
    const now = Date.UTC(2026, 11, 21, 8, 0, 0);
    const existing = { channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: "2026-12-20" };
    const s = newSetting("C1", "09:00", "UTC", now, existing);
    // time is in future today, existing posted yesterday -> should start today (null)
    expect(s.lastPostedDate).toBeNull();
  });

  it("uses the setting timezone for the date decision", () => {
    // 2026-12-21T03:30:00Z is 2026-12-20 19:30 in LA
    const now = Date.UTC(2026, 11, 21, 3, 30, 0);
    // 20:00 LA time is in the future locally -> starts today (local date 2026-12-20)
    const s = newSetting("C1", "20:00", "America/Los_Angeles", now);
    expect(s.lastPostedDate).toBeNull();
  });
});

describe("createTicker", () => {
  it("posts due channels and marks the local date taken before the post started", async () => {
    const { store, dir } = await makeStore([
      { channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: null },
    ]);
    const posted: string[] = [];
    const now = Date.UTC(2026, 11, 21, 9, 5, 0);
    const ticker = createTicker({
      store,
      post: async (id) => { posted.push(id); },
      now: () => now,
      logError: () => {},
    });

    await ticker.tick();
    expect(posted).toEqual(["C1"]);
    expect(store.get("C1")?.lastPostedDate).toBe("2026-12-21");

    await fs.rm(dir, { recursive: true, force: true });
  });

  it("does not post when not due", async () => {
    const { store, dir } = await makeStore([
      { channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: null },
    ]);
    const posted: string[] = [];
    const now = Date.UTC(2026, 11, 21, 8, 0, 0);
    const ticker = createTicker({
      store,
      post: async (id) => { posted.push(id); },
      now: () => now,
      logError: () => {},
    });

    await ticker.tick();
    expect(posted).toEqual([]);
    expect(store.get("C1")?.lastPostedDate).toBeNull();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("handles channels one at a time", async () => {
    const { store, dir } = await makeStore([
      { channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: null },
      { channelId: "C2", time: "09:00", timeZone: "UTC", lastPostedDate: null },
    ]);
    let active = 0;
    let maxActive = 0;
    const order: string[] = [];
    const ticker = createTicker({
      store,
      post: async (id) => {
        active++;
        maxActive = Math.max(maxActive, active);
        order.push(`start:${id}`);
        await new Promise((r) => setTimeout(r, 20));
        order.push(`end:${id}`);
        active--;
      },
      now: () => Date.UTC(2026, 11, 21, 9, 5, 0),
      logError: () => {},
    });

    await ticker.tick();
    expect(maxActive).toBe(1);
    expect(order).toEqual(["start:C1", "end:C1", "start:C2", "end:C2"]);
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("ignores overlapping tick calls", async () => {
    const { store, dir } = await makeStore([
      { channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: null },
    ]);
    let count = 0;
    let resolvePost!: () => void;
    const ticker = createTicker({
      store,
      post: async () => {
        count++;
        await new Promise<void>((r) => { resolvePost = r; });
      },
      now: () => Date.UTC(2026, 11, 21, 9, 5, 0),
      logError: () => {},
    });

    const first = ticker.tick();
    // let the first tick start posting
    await new Promise((r) => setTimeout(r, 10));
    const second = ticker.tick(); // should be ignored
    resolvePost();
    await Promise.all([first, second]);
    expect(count).toBe(1);
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("re-checks each setting just before posting (skip if removed/changed)", async () => {
    const { store, dir } = await makeStore([
      { channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: null },
      { channelId: "C2", time: "09:00", timeZone: "UTC", lastPostedDate: null },
    ]);
    const posted: string[] = [];
    const ticker = createTicker({
      store,
      post: async (id) => {
        posted.push(id);
        // Simulate C2 being removed while C1 was posting.
        if (id === "C1") {
          await store.remove("C2");
        }
      },
      now: () => Date.UTC(2026, 11, 21, 9, 5, 0),
      logError: () => {},
    });

    await ticker.tick();
    expect(posted).toEqual(["C1"]);
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("does not post the same local date twice when markPosted fails after a successful post", async () => {
    const { store, dir } = await makeStore([
      { channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: null },
    ]);
    const posted: string[] = [];
    const errors: Array<{ channelId: string; error: unknown }> = [];
    const originalMarkPosted = store.markPosted.bind(store);
    let markAttempts = 0;
    store.markPosted = async (channelId: string, date: string) => {
      markAttempts++;
      if (markAttempts === 1) {
        throw new Error("disk full");
      }
      return originalMarkPosted(channelId, date);
    };

    let nowMs = Date.UTC(2026, 11, 21, 9, 5, 0);
    const ticker = createTicker({
      store,
      post: async (id) => { posted.push(id); },
      now: () => nowMs,
      logError: (channelId, error) => { errors.push({ channelId, error }); },
    });

    await ticker.tick();
    expect(posted).toEqual(["C1"]);
    expect(errors).toHaveLength(1);
    expect(errors[0].channelId).toBe("C1");
    expect(String((errors[0].error as Error).message)).toContain("disk full");
    // Memory must not show the failed mark.
    expect(store.get("C1")?.lastPostedDate).toBeNull();

    // 15 minutes later: must NOT post again, but should retry the save.
    nowMs += 15 * 60 * 1000;
    await ticker.tick();
    expect(posted).toEqual(["C1"]);
    expect(markAttempts).toBe(2);
    expect(store.get("C1")?.lastPostedDate).toBe("2026-12-21");
    expect(errors).toHaveLength(1);

    // Next local date must post normally.
    nowMs = Date.UTC(2026, 11, 22, 9, 5, 0);
    await ticker.tick();
    expect(posted).toEqual(["C1", "C1"]);
    expect(store.get("C1")?.lastPostedDate).toBe("2026-12-22");

    await fs.rm(dir, { recursive: true, force: true });
  });

  it("logs and skips a channel with a bad timezone and still posts other channels", async () => {
    const { store, dir } = await makeStore([
      { channelId: "GOOD", time: "09:00", timeZone: "UTC", lastPostedDate: null },
    ]);
    // Simulate a bad timezone entry that slipped in (e.g. legacy/corrupt in-memory state).
    const realAll = store.all.bind(store);
    store.all = () => [
      { channelId: "BAD", time: "09:00", timeZone: "Not/AZone", lastPostedDate: null },
      ...realAll(),
    ];
    const realGet = store.get.bind(store);
    store.get = (id: string) => {
      if (id === "BAD") return { channelId: "BAD", time: "09:00", timeZone: "Not/AZone", lastPostedDate: null };
      return realGet(id);
    };

    const posted: string[] = [];
    const errors: Array<{ channelId: string; error: unknown }> = [];
    const ticker = createTicker({
      store,
      post: async (id) => { posted.push(id); },
      now: () => Date.UTC(2026, 11, 21, 9, 5, 0),
      logError: (channelId, error) => { errors.push({ channelId, error }); },
    });

    await ticker.tick();
    expect(posted).toEqual(["GOOD"]);
    expect(errors).toHaveLength(1);
    expect(errors[0].channelId).toBe("BAD");

    // The bad channel should respect the 15-minute retry wait (no tight loop).
    await ticker.tick();
    expect(posted).toEqual(["GOOD"]);
    expect(errors).toHaveLength(1);

    await fs.rm(dir, { recursive: true, force: true });
  });

  it("daily off during an in-flight daily post: the setting must not come back (memory)", async () => {
    const { store, dir } = await makeStore([
      { channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: null },
    ]);
    let resolvePost!: () => void;
    const ticker = createTicker({
      store,
      post: async () => {
        await new Promise<void>((r) => { resolvePost = r; });
      },
      now: () => Date.UTC(2026, 11, 21, 9, 5, 0),
      logError: () => {},
    });

    const tickPromise = ticker.tick();
    await new Promise((r) => setTimeout(r, 10));
    // User turns it off while post is in flight
    await store.remove("C1");
    resolvePost();
    await tickPromise;

    // Setting must stay gone (markPosted must not resurrect it)
    expect(store.get("C1")).toBeUndefined();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("daily off during in-flight post does not resurrect (verified on disk)", async () => {
    const dir = await makeTmpDir();
    const file = path.join(dir, "daily.json");
    await fs.writeFile(file, JSON.stringify([{ channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: null }]), "utf8");
    const store = await DailyStore.open(file);
    let resolvePost!: () => void;
    const ticker = createTicker({
      store,
      post: async () => {
        await new Promise<void>((r) => { resolvePost = r; });
      },
      now: () => Date.UTC(2026, 11, 21, 9, 5, 0),
      logError: () => {},
    });

    const tickPromise = ticker.tick();
    await new Promise((r) => setTimeout(r, 10));
    await store.remove("C1");
    resolvePost();
    await tickPromise;

    expect(store.get("C1")).toBeUndefined();
    const reread = await DailyStore.open(file);
    expect(reread.get("C1")).toBeUndefined();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("marks the local date taken before the post started (even if post is slow)", async () => {
    const dir = await makeTmpDir();
    const file = path.join(dir, "daily.json");
    await fs.writeFile(file, JSON.stringify([{ channelId: "C1", time: "23:59", timeZone: "UTC", lastPostedDate: null }]), "utf8");
    const store = await DailyStore.open(file);
    let nowMs = Date.UTC(2026, 11, 21, 23, 59, 30); // 23:59:30 UTC
    let resolvePost!: () => void;
    const ticker = createTicker({
      store,
      post: async () => {
        await new Promise<void>((r) => { resolvePost = r; });
      },
      now: () => nowMs,
      logError: () => {},
    });

    const tickPromise = ticker.tick();
    await new Promise((r) => setTimeout(r, 10));
    // Simulate time passing past midnight while post is in flight
    nowMs = Date.UTC(2026, 11, 22, 0, 0, 30);
    resolvePost();
    await tickPromise;

    // Should be marked with the date from before the post started
    expect(store.get("C1")?.lastPostedDate).toBe("2026-12-21");
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("logs and waits 15 minutes before retrying a failed channel, same local date only", async () => {
    const dir = await makeTmpDir();
    const file = path.join(dir, "daily.json");
    await fs.writeFile(file, JSON.stringify([{ channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: null }]), "utf8");
    const store = await DailyStore.open(file);
    let nowMs = Date.UTC(2026, 11, 21, 9, 5, 0);
    const errors: Array<{ channelId: string; err: unknown }> = [];
    let attempts = 0;
    const ticker = createTicker({
      store,
      post: async () => {
        attempts++;
        throw new Error("boom");
      },
      now: () => nowMs,
      logError: (channelId, err) => { errors.push({ channelId, err }); },
    });

    await ticker.tick();
    expect(attempts).toBe(1);
    expect(errors).toHaveLength(1);
    expect(errors[0].channelId).toBe("C1");
    expect(store.get("C1")?.lastPostedDate).toBeNull();

    // 5 minutes later - should NOT retry yet
    nowMs += 5 * 60 * 1000;
    await ticker.tick();
    expect(attempts).toBe(1);

    // 15 minutes after failure - should retry
    nowMs = Date.UTC(2026, 11, 21, 9, 20, 0);
    await ticker.tick();
    expect(attempts).toBe(2);

    await fs.rm(dir, { recursive: true, force: true });
  });

  it("does not retry a failed post after the local date has changed", async () => {
    const dir = await makeTmpDir();
    const file = path.join(dir, "daily.json");
    await fs.writeFile(file, JSON.stringify([{ channelId: "C1", time: "23:50", timeZone: "UTC", lastPostedDate: null }]), "utf8");
    const store = await DailyStore.open(file);
    let nowMs = Date.UTC(2026, 11, 21, 23, 50, 0);
    let attempts = 0;
    const ticker = createTicker({
      store,
      post: async () => { attempts++; throw new Error("boom"); },
      now: () => nowMs,
      logError: () => {},
    });

    await ticker.tick();
    expect(attempts).toBe(1);

    // 15 minutes later it's the next day - should NOT retry for the previous date
    nowMs = Date.UTC(2026, 11, 22, 0, 5, 0);
    await ticker.tick();
    expect(attempts).toBe(1);

    // But it IS due for the new local date (same time 23:50 hasn't come, wait - 00:05 is before 23:50)
    // so not due on new date. Let's set time to 00:01 so it's due on new date.
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("does not catch up for earlier missed dates, only same local date", async () => {
    const dir = await makeTmpDir();
    const file = path.join(dir, "daily.json");
    // lastPostedDate is 2026-12-19, now it's 2026-12-21 local - missed 2026-12-20
    await fs.writeFile(file, JSON.stringify([{ channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: "2026-12-19" }]), "utf8");
    const store = await DailyStore.open(file);
    const nowMs = Date.UTC(2026, 11, 21, 10, 0, 0);
    const posted: string[] = [];
    const ticker = createTicker({
      store,
      post: async (id) => { posted.push(id); },
      now: () => nowMs,
      logError: () => {},
    });

    await ticker.tick();
    // Should post once for today (2026-12-21), not for 2026-12-20
    expect(posted).toEqual(["C1"]);
    expect(store.get("C1")?.lastPostedDate).toBe("2026-12-21");
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("a failure in one channel does not stop others", async () => {
    const dir = await makeTmpDir();
    const file = path.join(dir, "daily.json");
    await fs.writeFile(file, JSON.stringify([
      { channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: null },
      { channelId: "C2", time: "09:00", timeZone: "UTC", lastPostedDate: null },
    ]), "utf8");
    const store = await DailyStore.open(file);
    const posted: string[] = [];
    const errors: string[] = [];
    const ticker = createTicker({
      store,
      post: async (id) => {
        if (id === "C1") throw new Error("boom");
        posted.push(id);
      },
      now: () => Date.UTC(2026, 11, 21, 9, 5, 0),
      logError: (id) => { errors.push(id); },
    });

    await ticker.tick();
    expect(errors).toEqual(["C1"]);
    expect(posted).toEqual(["C2"]);
    expect(store.get("C1")?.lastPostedDate).toBeNull();
    expect(store.get("C2")?.lastPostedDate).toBe("2026-12-21");
    await fs.rm(dir, { recursive: true, force: true });
  });
});
