import type { DailySetting } from "./types.js";
import { DailyStore } from "./store.js";

export { DailyStore };

export function localDateTime(nowMs: number, timeZone: string): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(nowMs));

  const get = (type: Intl.DateTimeFormatPartTypes): string => {
    const part = parts.find((p) => p.type === type);
    return part ? part.value : "";
  };

  const year = get("year");
  const month = get("month");
  const day = get("day");
  let hour = get("hour");
  const minute = get("minute");

  // Guard against environments that return "24" for midnight.
  if (hour === "24") hour = "00";

  return {
    date: `${year}-${month}-${day}`,
    time: `${hour}:${minute}`,
  };
}

export function isDue(s: DailySetting, nowMs: number): boolean {
  const local = localDateTime(nowMs, s.timeZone);
  if (local.time < s.time) {
    return false;
  }
  if (s.lastPostedDate === null) {
    return true;
  }
  // Due if last posted before the local date. Not due if already posted today or later.
  return s.lastPostedDate < local.date;
}

export function newSetting(
  channelId: string,
  time: string,
  timeZone: string,
  nowMs: number,
  existing?: DailySetting,
): DailySetting {
  const local = localDateTime(nowMs, timeZone);
  const postedToday = existing?.lastPostedDate === local.date;
  const timePassed = local.time >= time;

  // "Setting a time that has already passed today starts tomorrow."
  // "when existing already posted today" also starts tomorrow (keep today marked).
  const lastPostedDate = timePassed || postedToday ? local.date : null;

  return {
    channelId,
    time,
    timeZone,
    lastPostedDate,
  };
}

export function createTicker(deps: {
  store: DailyStore;
  post: (channelId: string) => Promise<void>;
  now: () => number;
  logError: (channelId: string, error: unknown) => void;
}): { tick(): Promise<void> } {
  let ticking = false;
  const retryAfter = new Map<string, number>();
  // Dates that were successfully posted but whose markPosted failed.
  // Retried on later ticks (save only, never re-post) until the save works.
  const pendingMark = new Map<string, string>();

  function clearIfNewLocalDate(setting: DailySetting, nowMs: number): void {
    const pendingDate = pendingMark.get(setting.channelId);
    if (pendingDate === undefined) return;
    let localDate: string;
    try {
      localDate = localDateTime(nowMs, setting.timeZone).date;
    } catch {
      // Can't determine local date (bad timezone). Keep the pending mark; the
      // per-channel error handler will apply the retry cooldown.
      return;
    }
    if (localDate !== pendingDate) {
      // New local date: the missed-save date is in the past; normal due logic applies.
      pendingMark.delete(setting.channelId);
      retryAfter.delete(setting.channelId);
    }
  }

  async function retryPendingMark(
    setting: DailySetting,
    nowMs: number,
  ): Promise<void> {
    const pendingDate = pendingMark.get(setting.channelId);
    if (pendingDate === undefined) return;
    const blockedUntil = retryAfter.get(setting.channelId);
    if (blockedUntil !== undefined && nowMs < blockedUntil) {
      return;
    }
    try {
      await deps.store.markPosted(setting.channelId, pendingDate);
      // Only clear when the setting is actually marked (or was removed).
      // If it still isn't marked, keep retrying.
      const current = deps.store.get(setting.channelId);
      if (!current || current.lastPostedDate === pendingDate) {
        pendingMark.delete(setting.channelId);
        retryAfter.delete(setting.channelId);
      } else {
        // Setting exists but wasn't marked (shouldn't happen) - retry later.
        deps.logError(setting.channelId, new Error("markPosted did not persist"));
        retryAfter.set(setting.channelId, deps.now() + 15 * 60 * 1000);
      }
    } catch (err) {
      deps.logError(setting.channelId, err);
      retryAfter.set(setting.channelId, deps.now() + 15 * 60 * 1000);
    }
  }

  async function tick(): Promise<void> {
    if (ticking) return;
    ticking = true;
    try {
      const settings = deps.store.all();
      for (const setting of settings) {
        try {
          const nowMs = deps.now();
          // Drop a pending mark once the local date has rolled over.
          clearIfNewLocalDate(setting, nowMs);

          // If a previous post succeeded but the save failed, retry only the save.
          if (pendingMark.has(setting.channelId)) {
            await retryPendingMark(setting, nowMs);
            continue;
          }

          // Respect per-channel retry cooldown after a failure (including bad timezone).
          const blockedUntil = retryAfter.get(setting.channelId);
          if (blockedUntil !== undefined && nowMs < blockedUntil) {
            continue;
          }

          // Skip if not due.
          if (!isDue(setting, nowMs)) {
            continue;
          }

          // Re-check the setting just before posting.
          const current = deps.store.get(setting.channelId);
          if (!current) {
            continue;
          }
          const checkNow = deps.now();
          if (!isDue(current, checkNow)) {
            continue;
          }
          // Mark the local date taken before the post started.
          const postLocalDate = localDateTime(checkNow, current.timeZone).date;

          try {
            await deps.post(setting.channelId);
          } catch (err) {
            deps.logError(setting.channelId, err);
            // Wait 15 minutes before retrying this channel.
            retryAfter.set(setting.channelId, deps.now() + 15 * 60 * 1000);
            continue;
          }

          // Post succeeded. The channel must not be posted again for this local date,
          // even if persisting the mark fails.
          pendingMark.set(setting.channelId, postLocalDate);
          try {
            await deps.store.markPosted(setting.channelId, postLocalDate);
            // Confirm the mark took effect (markPosted is a no-op if setting is gone).
            const after = deps.store.get(setting.channelId);
            if (!after || after.lastPostedDate === postLocalDate) {
              pendingMark.delete(setting.channelId);
              retryAfter.delete(setting.channelId);
            } else {
              // Unexpected: setting exists but date not updated. Keep retrying save.
              deps.logError(setting.channelId, new Error("markPosted did not persist"));
              retryAfter.set(setting.channelId, deps.now() + 15 * 60 * 1000);
            }
          } catch (err) {
            // Save failed after a successful post: log it, keep the in-memory guard,
            // and retry only the save on later ticks.
            deps.logError(setting.channelId, err);
            retryAfter.set(setting.channelId, deps.now() + 15 * 60 * 1000);
          }
        } catch (err) {
          // A bad setting (e.g. unknown timezone) must not stop other channels.
          deps.logError(setting.channelId, err);
          retryAfter.set(setting.channelId, deps.now() + 15 * 60 * 1000);
        }
      }
    } finally {
      ticking = false;
    }
  }

  return { tick };
}
