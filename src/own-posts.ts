import fs from "node:fs/promises";
import { DAY_MS } from "./types.js";
import { atomicWrite } from "./store.js";

const MAX_AGE_MS = 60 * DAY_MS;
const SLACK_TS_PATTERN = /^\d+(?:\.\d+)?$/;

type OwnPostsData = Record<string, string[]>;

function tsToMs(value: string): number | null {
  if (!SLACK_TS_PATTERN.test(value)) return null;
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  const ms = Math.floor(seconds * 1000);
  if (!Number.isFinite(ms)) return null;
  return ms;
}

function isTs(value: unknown): value is string {
  return typeof value === "string" && tsToMs(value) !== null;
}

function parseOwnPosts(raw: string, filePath: string): Map<string, string[]> {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(`Own posts file is damaged: ${filePath}`);
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new Error(`Own posts file has wrong shape: ${filePath}`);
  }
  const posts = new Map<string, string[]>();
  for (const [channelId, value] of Object.entries(data as Record<string, unknown>)) {
    if (channelId.length === 0 || !Array.isArray(value)) {
      throw new Error(`Own posts file has wrong shape: ${filePath}`);
    }
    const seen = new Set<string>();
    const list: string[] = [];
    for (const entry of value) {
      if (!isTs(entry)) {
        throw new Error(`Own posts file has wrong shape: ${filePath}`);
      }
      if (!seen.has(entry)) {
        seen.add(entry);
        list.push(entry);
      }
    }
    if (list.length > 0) {
      posts.set(channelId, list);
    }
  }
  return posts;
}

function serialize(posts: Map<string, string[]>): string {
  const data: OwnPostsData = {};
  for (const [channelId, list] of posts) {
    if (list.length > 0) {
      data[channelId] = list;
    }
  }
  return JSON.stringify(data, null, 2) + "\n";
}

export class OwnPosts {
  private readonly filePath: string;
  private posts: Map<string, string[]>;
  private writeQueue: Promise<void> = Promise.resolve();

  private constructor(filePath: string, posts: Map<string, string[]>) {
    this.filePath = filePath;
    this.posts = posts;
  }

  static async open(filePath: string): Promise<OwnPosts> {
    let raw: string;
    try {
      raw = await fs.readFile(filePath, "utf8");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        return new OwnPosts(filePath, new Map());
      }
      throw new Error(`Could not read own posts file: ${filePath}`);
    }
    const posts = parseOwnPosts(raw, filePath);
    return new OwnPosts(filePath, posts);
  }

  has(channelId: string, ts: string): boolean {
    return this.posts.get(channelId)?.includes(ts) ?? false;
  }

  async add(channelId: string, ts: string, nowMs: number): Promise<void> {
    return this.enqueue(async () => {
      const next = new Map<string, string[]>();
      for (const [id, list] of this.posts) {
        next.set(id, [...list]);
      }
      const channelList = next.get(channelId);
      if (channelList === undefined) {
        next.set(channelId, [ts]);
      } else if (!channelList.includes(ts)) {
        channelList.push(ts);
      }

      const cutoffMs = nowMs - MAX_AGE_MS;
      for (const [id, list] of next) {
        const kept = list.filter((entry) => {
          const ms = tsToMs(entry);
          return ms !== null && ms >= cutoffMs;
        });
        if (kept.length === 0) {
          next.delete(id);
        } else {
          next.set(id, kept);
        }
      }

      // Keep the new entry in memory even if saving fails.
      this.posts = next;
      await this.persist(next);
    });
  }

  private persist(posts: Map<string, string[]>): Promise<void> {
    return atomicWrite(this.filePath, serialize(posts));
  }

  private enqueue(fn: () => Promise<void>): Promise<void> {
    const run = this.writeQueue.then(fn, fn);
    this.writeQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}
