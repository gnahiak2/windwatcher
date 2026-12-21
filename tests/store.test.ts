import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DailyStore } from "../src/store.js";

async function makeTmpDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), "windwatcher-store-"));
}

describe("DailyStore", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await makeTmpDir();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("returns no settings when the file is missing", async () => {
    const store = await DailyStore.open(path.join(dir, "missing.json"));
    expect(store.all()).toEqual([]);
    expect(store.get("C1")).toBeUndefined();
  });

  it("creates the parent folder when saving a new file", async () => {
    const file = path.join(dir, "nested", "deep", "daily.json");
    const store = await DailyStore.open(file);
    await store.set({ channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: null });

    const store2 = await DailyStore.open(file);
    expect(store2.get("C1")).toEqual({
      channelId: "C1",
      time: "09:00",
      timeZone: "UTC",
      lastPostedDate: null,
    });
  });

  it("round-trips settings", async () => {
    const file = path.join(dir, "daily.json");
    const store = await DailyStore.open(file);
    const a = { channelId: "C1", time: "09:00", timeZone: "Australia/Sydney", lastPostedDate: null };
    const b = { channelId: "C2", time: "17:30", timeZone: "America/New_York", lastPostedDate: "2026-12-20" };
    await store.set(a);
    await store.set(b);

    const store2 = await DailyStore.open(file);
    expect(store2.all()).toHaveLength(2);
    expect(store2.get("C1")).toEqual(a);
    expect(store2.get("C2")).toEqual(b);
  });

  it("overwrites an existing setting for the same channel", async () => {
    const file = path.join(dir, "daily.json");
    const store = await DailyStore.open(file);
    await store.set({ channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: null });
    await store.set({ channelId: "C1", time: "10:00", timeZone: "UTC", lastPostedDate: "2026-12-21" });

    const store2 = await DailyStore.open(file);
    expect(store2.all()).toHaveLength(1);
    expect(store2.get("C1")?.time).toBe("10:00");
  });

  it("removes a setting", async () => {
    const file = path.join(dir, "daily.json");
    const store = await DailyStore.open(file);
    await store.set({ channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: null });
    await store.set({ channelId: "C2", time: "10:00", timeZone: "UTC", lastPostedDate: null });
    await store.remove("C1");

    const store2 = await DailyStore.open(file);
    expect(store2.get("C1")).toBeUndefined();
    expect(store2.get("C2")).toBeDefined();
  });

  it("remove is harmless when the channel is missing", async () => {
    const file = path.join(dir, "daily.json");
    const store = await DailyStore.open(file);
    await store.remove("nope");
    expect(store.all()).toEqual([]);
  });

  it("markPosted updates only lastPostedDate and does nothing if setting is gone", async () => {
    const file = path.join(dir, "daily.json");
    const store = await DailyStore.open(file);
    await store.set({ channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: null });
    await store.markPosted("C1", "2026-12-21");
    await store.markPosted("missing", "2026-12-21");

    expect(store.get("C1")).toEqual({
      channelId: "C1",
      time: "09:00",
      timeZone: "UTC",
      lastPostedDate: "2026-12-21",
    });
    const store2 = await DailyStore.open(file);
    expect(store2.get("C1")?.lastPostedDate).toBe("2026-12-21");
    expect(store2.get("missing")).toBeUndefined();
  });

  it("throws a clear error naming the path for a damaged file", async () => {
    const file = path.join(dir, "daily.json");
    await fs.writeFile(file, "{not json", "utf8");
    await expect(DailyStore.open(file)).rejects.toThrow(file);
  });

  it("throws a clear error naming the path for a wrongly shaped file", async () => {
    const file = path.join(dir, "daily.json");
    await fs.writeFile(file, JSON.stringify({ nope: true }), "utf8");
    await expect(DailyStore.open(file)).rejects.toThrow(file);
  });

  it("throws a clear error for a wrongly shaped entry", async () => {
    const file = path.join(dir, "daily.json");
    await fs.writeFile(file, JSON.stringify([{ channelId: "C1", time: "9:00" }]), "utf8");
    await expect(DailyStore.open(file)).rejects.toThrow(file);
  });

  it("throws a clear 'wrong shape' error naming the path for an unknown timezone", async () => {
    const file = path.join(dir, "daily.json");
    await fs.writeFile(
      file,
      JSON.stringify([{ channelId: "C1", time: "09:00", timeZone: "Not/AZone", lastPostedDate: null }]),
      "utf8",
    );
    await expect(DailyStore.open(file)).rejects.toThrow(`Daily settings file has wrong shape: ${file}`);
  });

  it("does not overwrite a damaged file on open", async () => {
    const file = path.join(dir, "daily.json");
    const original = "{not json";
    await fs.writeFile(file, original, "utf8");
    await expect(DailyStore.open(file)).rejects.toThrow();
    const after = await fs.readFile(file, "utf8");
    expect(after).toBe(original);
  });

  it("serialises writes so concurrent sets are not lost", async () => {
    const file = path.join(dir, "daily.json");
    const store = await DailyStore.open(file);
    await Promise.all([
      store.set({ channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: null }),
      store.set({ channelId: "C2", time: "10:00", timeZone: "UTC", lastPostedDate: null }),
      store.set({ channelId: "C3", time: "11:00", timeZone: "UTC", lastPostedDate: null }),
    ]);

    const store2 = await DailyStore.open(file);
    expect(store2.all().map((s) => s.channelId).sort()).toEqual(["C1", "C2", "C3"]);
  });

  it("a failed write does not block later writes and does not leave memory and disk disagreeing", async () => {
    const file = path.join(dir, "daily.json");
    const store = await DailyStore.open(file);
    await store.set({ channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: null });

    // Make the path a directory so rename/write fails on next save.
    const brokenFile = path.join(dir, "broken.json");
    const broken = await DailyStore.open(brokenFile);
    await broken.set({ channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: null });
    // Replace the file with a directory to force the next atomic write to fail.
    await fs.rm(brokenFile, { force: true });
    await fs.mkdir(brokenFile);

    const badSetting = { channelId: "C2", time: "10:00", timeZone: "UTC", lastPostedDate: null };
    await expect(broken.set(badSetting)).rejects.toThrow();

    // Memory must not contain the failed write.
    expect(broken.get("C2")).toBeUndefined();
    expect(broken.get("C1")).toBeDefined();

    // Restore path so later writes can succeed; the failed write must not block them.
    await fs.rm(brokenFile, { recursive: true, force: true });
    // Write a known-good file back (simulating recovery of the path); then ensure store can write again.
    await fs.writeFile(brokenFile, JSON.stringify([{ channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: null }]), "utf8");
    const broken2 = await DailyStore.open(brokenFile);
    await broken2.set({ channelId: "C2", time: "10:00", timeZone: "UTC", lastPostedDate: null });
    expect(broken2.get("C2")).toBeDefined();
    const reread = await DailyStore.open(brokenFile);
    expect(reread.get("C2")).toBeDefined();
    expect(reread.get("C1")).toBeDefined();
  });

  it("a failed markPosted does not change memory", async () => {
    const file = path.join(dir, "daily.json");
    const store = await DailyStore.open(file);
    await store.set({ channelId: "C1", time: "09:00", timeZone: "UTC", lastPostedDate: null });

    // force failure by making the file path a directory
    await fs.rm(file, { force: true });
    await fs.mkdir(file);
    await expect(store.markPosted("C1", "2026-12-21")).rejects.toThrow();

    expect(store.get("C1")?.lastPostedDate).toBeNull();
  });
});
