import { DAY_MS, WINDOW_DAYS } from "./types.js";
import type { ChannelSnapshot, ChannelStats, Report, Verdict } from "./types.js";

export function computeStats(s: ChannelSnapshot): ChannelStats {
  const windowStart = Math.max(s.createdMs, s.nowMs - WINDOW_DAYS * DAY_MS);
  const windowDays = Math.max(1, (s.nowMs - windowStart) / DAY_MS);

  const windowMessages = s.messages.filter((m) => m.tsMs >= windowStart && m.tsMs <= s.nowMs);
  const previousStart = windowStart - WINDOW_DAYS * DAY_MS;
  const previousFullyCovered = s.createdMs <= previousStart;
  const previousMessages = previousFullyCovered
    ? s.messages.filter((m) => m.tsMs >= previousStart && m.tsMs < windowStart).length
    : null;

  const memberSet = new Set(s.humanMemberIds);
  const talkerSet = new Set<string>();
  for (const m of windowMessages) {
    if (memberSet.has(m.userId)) {
      talkerSet.add(m.userId);
    }
  }

  let topLevel = 0;
  let topLevelWithReply = 0;
  for (const m of windowMessages) {
    if (!m.isReply) {
      topLevel += 1;
      if (m.hasOtherHumanReply) {
        topLevelWithReply += 1;
      }
    }
  }
  const replyRate = topLevel === 0 ? null : topLevelWithReply / topLevel;

  let lastMessageMs: number | null = null;
  for (const m of s.messages) {
    if (m.tsMs > s.nowMs) continue;
    if (lastMessageMs === null || m.tsMs > lastMessageMs) {
      lastMessageMs = m.tsMs;
    }
  }

  const longestSilenceMs = computeLongestSilence(windowStart, s.nowMs, windowMessages);

  return {
    windowDays,
    lastMessageMs,
    messages: windowMessages.length,
    previousMessages,
    talkers: talkerSet.size,
    members: s.humanMemberIds.length,
    replyRate,
    longestSilenceMs,
  };
}

function computeLongestSilence(windowStart: number, nowMs: number, windowMessages: { tsMs: number }[]): number {
  if (windowMessages.length === 0) {
    return Math.max(0, nowMs - windowStart);
  }
  const times = windowMessages.map((m) => m.tsMs).sort((a, b) => a - b);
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

  // Time since last human message: 0 at <=1 day, 1 at >=7 days.
  let timeDead = 1;
  if (stats.lastMessageMs !== null) {
    const daysSince = (nowMs - stats.lastMessageMs) / DAY_MS;
    timeDead = clamp01((daysSince - 1) / (7 - 1));
  }

  // Human messages per day: 1 at 0, 0 at >=10.
  const perDay = stats.messages / Math.max(1, stats.windowDays);
  const msgDead = perDay >= 10 ? 0 : clamp01(1 - Math.log(1 + perDay) / Math.log(11));

  // Share of members talking: 1 at 0%, 0 at >=25%. Zero members counts as fully dead.
  let shareDead = 1;
  if (stats.members > 0) {
    const share = stats.talkers / stats.members;
    shareDead = clamp01(1 - share / 0.25);
  }

  // Messages with reply: 1 at 0%, 0 at >=50%. Null counts as fully dead.
  let replyDead = 1;
  if (stats.replyRate !== null) {
    replyDead = clamp01(1 - stats.replyRate / 0.5);
  }

  const total = timeDead * 35 + msgDead * 30 + shareDead * 20 + replyDead * 15;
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

export function buildReport(s: ChannelSnapshot): Report {
  const stats = computeStats(s);
  const score = scoreStats(stats, s.nowMs);
  return {
    channelName: s.channelName,
    nowMs: s.nowMs,
    stats,
    score,
    verdict: verdictFor(score),
  };
}
