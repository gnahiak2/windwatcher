import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { OwnPosts } from "../src/own-posts.js";

const DAY_MS = 86_400_000;
const NOW_MS = 1_700_000_000_000;

function tsMsText(ms: number): string {
  return (ms / 1000).toFixed(6);
}

describe("OwnPosts", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "windwatcher-own-posts-"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("returns empty when the file is missing", async () => {
    const store = await OwnPosts.open(path.join(dir, "own-posts.json"));
    expect(store.has("C1", tsMsText(NOW_MS))).toBe(false);
  });

  it("persists posts across reopen with only channelId to ts arrays", async () => {
    const file = path.join(dir, "nested", "own-posts.json");
    const store = await OwnPosts.open(file);
    const tsA = tsMsText(NOW_MS - 1000);
    const tsB = tsMsText(NOW_MS - 500);
    const tsC = tsMsText(NOW_MS);
    await store.add("C1", tsA, NOW_MS);
    await store.add("C1", tsB, NOW_MS);
    await store.add("C2", tsC, NOW_MS);

    const reopened = await OwnPosts.open(file);
    expect(reopened.has("C1", tsA)).toBe(true);
    expect(reopened.has("C1", tsB)).toBe(true);
    expect(reopened.has("C2", tsC)).toBe(true);
    expect(reopened.has("C1", tsC)).toBe(false);
    expect(reopened.has("C2", tsA)).toBe(false);

    const raw = JSON.parse(await fs.readFile(file, "utf8"));
    expect(raw).toEqual({ C1: [tsA, tsB], C2: [tsC] });
  });

  it("does not store the same ts twice", async () => {
    const file = path.join(dir, "own-posts.json");
    const store = await OwnPosts.open(file);
    const ts = tsMsText(NOW_MS);
    await store.add("C1", ts, NOW_MS);
    await store.add("C1", ts, NOW_MS + 1000);

    const raw = JSON.parse(await fs.readFile(file, "utf8"));
    expect(raw).toEqual({ C1: [ts] });
  });

  it("drops entries older than 60 days in every channel on add", async () => {
    const file = path.join(dir, "own-posts.json");
    const cutoffMs = NOW_MS - 60 * DAY_MS;
    const oldTs = tsMsText(cutoffMs - 1);
    const boundaryTs = tsMsText(cutoffMs);
    const freshC1Ts = tsMsText(NOW_MS - 5 * DAY_MS);
    const oldC2Ts = tsMsText(NOW_MS - 61 * DAY_MS);
    const freshC3Ts = tsMsText(NOW_MS - 2 * DAY_MS);
    await fs.writeFile(
      file,
      JSON.stringify({
        C1: [oldTs, boundaryTs, freshC1Ts],
        C2: [oldC2Ts],
        C3: [freshC3Ts],
      }),
      "utf8",
    );

    const store = await OwnPosts.open(file);
    const addedTs = tsMsText(NOW_MS);
    await store.add("C1", addedTs, NOW_MS);

    const reopened = await OwnPosts.open(file);
    expect(reopened.has("C1", oldTs)).toBe(false);
    expect(reopened.has("C1", boundaryTs)).toBe(true);
    expect(reopened.has("C1", freshC1Ts)).toBe(true);
    expect(reopened.has("C1", addedTs)).toBe(true);
    expect(reopened.has("C2", oldC2Ts)).toBe(false);
    expect(reopened.has("C3", freshC3Ts)).toBe(true);

    const raw = JSON.parse(await fs.readFile(file, "utf8"));
    expect(raw.C2).toBeUndefined();
  });

  it("throws a clear error naming the path for a damaged file", async () => {
    const file = path.join(dir, "own-posts.json");
    const original = "{not json";
    await fs.writeFile(file, original, "utf8");

    await expect(OwnPosts.open(file)).rejects.toThrow(`Own posts file is damaged: ${file}`);
    expect(await fs.readFile(file, "utf8")).toBe(original);
  });

  it("throws a clear error naming the path for a wrongly shaped file", async () => {
    const file = path.join(dir, "own-posts.json");
    const cases = [
      "null",
      JSON.stringify([]),
      JSON.stringify({ "": [] }),
      JSON.stringify({ C1: "not an array" }),
      JSON.stringify({ C1: [123] }),
      JSON.stringify({ C1: ["not-a-ts"] }),
      JSON.stringify({ C1: ["1700000000abc"] }),
    ];
    for (const content of cases) {
      await fs.writeFile(file, content, "utf8");
      await expect(OwnPosts.open(file)).rejects.toThrow(
        `Own posts file has wrong shape: ${file}`,
      );
    }
  });

  it("serialises writes so concurrent adds are not lost", async () => {
    const file = path.join(dir, "own-posts.json");
    const store = await OwnPosts.open(file);
    const tsA = tsMsText(NOW_MS - 3000);
    const tsB = tsMsText(NOW_MS - 2000);
    const tsC = tsMsText(NOW_MS - 1000);
    const tsD = tsMsText(NOW_MS);
    await Promise.all([
      store.add("C1", tsA, NOW_MS),
      store.add("C1", tsB, NOW_MS),
      store.add("C2", tsC, NOW_MS),
      store.add("C1", tsD, NOW_MS),
    ]);

    const reopened = await OwnPosts.open(file);
    expect(reopened.has("C1", tsA)).toBe(true);
    expect(reopened.has("C1", tsB)).toBe(true);
    expect(reopened.has("C1", tsD)).toBe(true);
    expect(reopened.has("C2", tsC)).toBe(true);
  });

  it("keeps the ts in memory when saving fails and keeps saving later", async () => {
    const file = path.join(dir, "own-posts.json");
    const store = await OwnPosts.open(file);
    const tsA = tsMsText(NOW_MS - 2000);
    const tsB = tsMsText(NOW_MS - 1000);
    const tsC = tsMsText(NOW_MS);
    await store.add("C1", tsA, NOW_MS);

    await fs.rm(file, { force: true });
    await fs.mkdir(file);
    await expect(store.add("C1", tsB, NOW_MS)).rejects.toThrow();

    expect(store.has("C1", tsA)).toBe(true);
    expect(store.has("C1", tsB)).toBe(true);

    await fs.rm(file, { recursive: true, force: true });
    await store.add("C1", tsC, NOW_MS);

    const reopened = await OwnPosts.open(file);
    expect(reopened.has("C1", tsA)).toBe(true);
    expect(reopened.has("C1", tsB)).toBe(true);
    expect(reopened.has("C1", tsC)).toBe(true);
  });
});
