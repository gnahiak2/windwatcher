import { DAY_MS, WINDOW_DAYS } from "./types.js";
import type { ChannelSnapshot, ChannelStats, Report, Verdict } from "./types.js";

function countThreadReplies(
  threadReplies: ChannelSnapshot["threadReplies"],
  startMs: number,
  endMs: number,
  endInclusive: boolean,
): number {
  let total = 0;
  for (const thread of threadReplies) {
    const inRange =
      thread.atMs >= startMs &&
      (endInclusive ? thread.atMs <= endMs : thread.atMs < endMs);
    if (inRange) total += thread.count;
  }
  return total;
}

function computeLastMessageMs(messageTimesMs: number[], nowMs: number): number | null {
  let latest: number | null = null;
  for (const ms of messageTimesMs) {
    if (ms > nowMs) continue;
    if (latest === null || ms > latest) latest = ms;
  }
  return latest;
}

export function computeStats(s: ChannelSnapshot, timeZone: string = "UTC"): ChannelStats {
  const windowStart = Math.max(s.createdMs, s.nowMs - WINDOW_DAYS * DAY_MS);
  const windowDays = Math.max(1, (s.nowMs - windowStart) / DAY_MS);

  const windowMessages = s.messageTimesMs.filter(
    (tsMs) => tsMs >= windowStart && tsMs <= s.nowMs,
  );
  const previousStart = windowStart - WINDOW_DAYS * DAY_MS;
  const previousFullyCovered = s.createdMs <= previousStart;
  const previousMessages = previousFullyCovered
    ? s.messageTimesMs.filter((tsMs) => tsMs >= previousStart && tsMs < windowStart).length +
      countThreadReplies(s.threadReplies, previousStart, windowStart, false)
    : null;

  const messages =
    windowMessages.length +
    countThreadReplies(s.threadReplies, windowStart, s.nowMs, true);
  const lastMessageMs = computeLastMessageMs(s.messageTimesMs, s.nowMs);
  const longestSilenceMs = computeLongestSilence(
    windowStart,
    s.nowMs,
    windowMessages,
  );
  const busiestStartHour = computeBusiestStartHour(windowMessages, timeZone);

  return {
    windowDays,
    lastMessageMs,
    messages,
    previousMessages,
    longestSilenceMs,
    busiestStartHour,
  };
}

function computeBusiestStartHour(
  windowMessages: number[],
  timeZone: string,
): number | null {
  if (windowMessages.length < 5) {
    return null;
  }

  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "2-digit",
    hourCycle: "h23",
  });
  const counts = new Array<number>(24).fill(0);

  for (const tsMs of windowMessages) {
    const parts = formatter.formatToParts(new Date(tsMs));
    const hourPart = parts.find((p) => p.type === "hour");
    let hour = hourPart ? Number.parseInt(hourPart.value, 10) : 0;
    if (hour === 24) {
      hour = 0;
    }
    counts[hour] += 1;
  }

  let bestStart = 0;
  let bestTotal = -1;
  for (let start = 0; start < 24; start++) {
    const total = counts[start] + counts[(start + 1) % 24] + counts[(start + 2) % 24];
    if (total > bestTotal) {
      bestTotal = total;
      bestStart = start;
    }
  }

  return bestStart;
}

function computeLongestSilence(
  windowStart: number,
  nowMs: number,
  windowMessages: number[],
): number {
  if (windowMessages.length === 0) {
    return Math.max(0, nowMs - windowStart);
  }
  const times = [...windowMessages].sort((a, b) => a - b);
  let longest = Math.max(0, times[0] - windowStart);
  for (let i = 1; i < times.length; i++) {
    const gap = times[i] - times[i - 1];
    if (gap > longest) longest = gap;
  }
  const tail = Math.max(0, nowMs - times[times.length - 1]);
  if (tail > longest) longest = tail;
  return longest;
}

function clamp01(n: number): number {
  if (n <= 0) return 0;
  if (n >= 1) return 1;
  return n;
}

export function scoreStats(stats: ChannelStats, nowMs: number): number {
  if (stats.messages === 0) {
    return 100;
  }

  // Time since last message: 0 at <=1 day, 1 at >=7 days.
  let timeDead = 1;
  if (stats.lastMessageMs !== null) {
    const daysSince = (nowMs - stats.lastMessageMs) / DAY_MS;
    timeDead = clamp01((daysSince - 1) / (7 - 1));
  }

  // Channel messages per day (deadness): 1 at 0, 0 at >=10.
  const perDay = stats.messages / Math.max(1, stats.windowDays);
  const msgDead = perDay >= 10 ? 0 : clamp01(1 - Math.log(1 + perDay) / Math.log(11));

  const total = timeDead * 55 + msgDead * 45;
  const rounded = Math.round(total);
  if (rounded < 0) return 0;
  if (rounded > 100) return 100;
  return rounded;
}

export function verdictFor(score: number): Verdict {
  if (score <= 24) return "gale";
  if (score <= 49) return "breezy";
  if (score <= 79) return "barely a breeze";
  return "dead calm";
}

export function buildReport(s: ChannelSnapshot, timeZone: string): Report {
  const stats = computeStats(s, timeZone);
  const score = scoreStats(stats, s.nowMs);
  return {
    channelName: s.channelName,
    nowMs: s.nowMs,
    stats,
    score,
    verdict: verdictFor(score),
    timeZone,
  };
}
