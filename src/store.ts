import fs from "node:fs/promises";
import path from "node:path";
import type { DailySetting } from "./types.js";

function isDailySetting(value: unknown): value is DailySetting {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.channelId === "string" &&
    v.channelId.length > 0 &&
    typeof v.time === "string" &&
    /^\d{2}:\d{2}$/.test(v.time) &&
    isValidTime(v.time) &&
    typeof v.timeZone === "string" &&
    v.timeZone.length > 0 &&
    (v.lastPostedDate === null ||
      (typeof v.lastPostedDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v.lastPostedDate)))
  );
}

function isValidTime(time: string): boolean {
  const m = /^(\d{2}):(\d{2})$/.exec(time);
  if (!m) return false;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59;
}

function isValidTimeZone(timeZone: string): boolean {
  try {
    // Throws RangeError for unknown IANA time zones.
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

function parseSettings(raw: string, filePath: string): DailySetting[] {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(`Daily settings file is damaged: ${filePath}`);
  }
  if (!Array.isArray(data)) {
    throw new Error(`Daily settings file has wrong shape: ${filePath}`);
  }
  for (const entry of data) {
    if (!isDailySetting(entry)) {
      throw new Error(`Daily settings file has wrong shape: ${filePath}`);
    }
    if (!isValidTimeZone((entry as DailySetting).timeZone)) {
      throw new Error(`Daily settings file has wrong shape: ${filePath}`);
    }
  }
  return data.map((e) => ({
    channelId: e.channelId,
    time: e.time,
    timeZone: e.timeZone,
    lastPostedDate: e.lastPostedDate,
  }));
}

export async function atomicWrite(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  try {
    await fs.writeFile(tmp, content, "utf8");
    await fs.rename(tmp, filePath);
  } catch (err) {
    try {
      await fs.unlink(tmp);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

export class DailyStore {
  private readonly filePath: string;
  private settings: DailySetting[];
  private writeQueue: Promise<void> = Promise.resolve();

  private constructor(filePath: string, settings: DailySetting[]) {
    this.filePath = filePath;
    this.settings = settings;
  }

  static async open(filePath: string): Promise<DailyStore> {
    let raw: string;
    try {
      raw = await fs.readFile(filePath, "utf8");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        return new DailyStore(filePath, []);
      }
      throw new Error(`Could not read daily settings file: ${filePath}`);
    }
    const settings = parseSettings(raw, filePath);
    return new DailyStore(filePath, settings);
  }

  get(channelId: string): DailySetting | undefined {
    const found = this.settings.find((s) => s.channelId === channelId);
    return found ? { ...found } : undefined;
  }

  all(): DailySetting[] {
    return this.settings.map((s) => ({ ...s }));
  }

  async set(setting: DailySetting): Promise<void> {
    return this.enqueue(async () => {
      const next = this.settings.filter((s) => s.channelId !== setting.channelId);
      next.push({ ...setting });
      await this.persist(next);
      this.settings = next;
    });
  }

  async remove(channelId: string): Promise<void> {
    return this.enqueue(async () => {
      const next = this.settings.filter((s) => s.channelId !== channelId);
      if (next.length === this.settings.length) {
        // nothing to do, but keep disk/memory consistent (no-op)
        return;
      }
      await this.persist(next);
      this.settings = next;
    });
  }

  /**
   * Does nothing if the setting is gone. Changes only lastPostedDate.
   */
  async markPosted(channelId: string, date: string): Promise<void> {
    return this.enqueue(async () => {
      const idx = this.settings.findIndex((s) => s.channelId === channelId);
      if (idx === -1) {
        return;
      }
      const next = this.settings.map((s) => ({ ...s }));
      next[idx] = { ...next[idx], lastPostedDate: date };
      await this.persist(next);
      this.settings = next;
    });
  }

  private persist(settings: DailySetting[]): Promise<void> {
    const content = JSON.stringify(settings, null, 2) + "\n";
    return atomicWrite(this.filePath, content);
  }

  private enqueue(fn: () => Promise<void>): Promise<void> {
    const run = this.writeQueue.then(fn, fn);
    // Keep the queue alive even if this write fails, so later writes are not blocked.
    this.writeQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}
