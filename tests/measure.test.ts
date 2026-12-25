import { describe, expect, it } from "bun:test";
import { buildReport, computeStats, scoreStats, verdictFor } from "../src/measure.js";
import { DAY_MS, type ChannelSnapshot, type ChannelStats } from "../src/types.js";

const NOW = 10_000 * DAY_MS;

function snap(overrides: Partial<ChannelSnapshot> = {}): ChannelSnapshot {
  return {
    channelName: "random",
    createdMs: 0,
    nowMs: NOW,
    messageTimesMs: [],
    threadReplies: [],
    lastActivityMs: null,
    ...overrides,
  };
}

function daysAgo(days: number, nowMs: number = NOW): number {
  return nowMs - days * DAY_MS;
}

function utc(year: number, month: number, day: number, hour: number, minute = 0): number {
  return Date.UTC(year, month - 1, day, hour, minute, 0, 0);
}

function snapAt(nowMs: number, messageTimesMs: number[]): ChannelSnapshot {
  const inRange = messageTimesMs.filter((tsMs) => tsMs >= 0 && tsMs <= nowMs);
  const lastActivityMs = inRange.length === 0 ? null : Math.max(...inRange);
  return {
    channelName: "random",
    createdMs: 0,
    nowMs,
    messageTimesMs,
    threadReplies: [],
    lastActivityMs,
  };
}

describe("computeStats", () => {
  it("computes window, previous count and silence from timestamps", () => {
    const windowStart = NOW - 30 * DAY_MS;
    const windowMessages = [
      9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 22, 24,
    ].map((day) => windowStart + day * DAY_MS);
    const previousMessages = Array.from(
      { length: 61 },
      (_, i) => windowStart - 30 * DAY_MS + i * 0.4 * DAY_MS,
    );

    const stats = computeStats(
      snap({
        messageTimesMs: [...previousMessages, ...windowMessages],
        lastActivityMs: windowStart + 24 * DAY_MS,
      }),
    );

    expect(stats.windowDays).toBe(30);
    expect(stats.lastMessageMs).toBe(windowStart + 24 * DAY_MS);
    expect(stats.messages).toBe(14);
    expect(stats.previousMessages).toBe(61);
    expect(stats.longestSilenceMs).toBe(9 * DAY_MS);
    expect(stats.busiestStartHour).toBe(0);
  });

  it("uses a 12-day-old channel window and omits previous comparison", () => {
    const createdMs = NOW - 12 * DAY_MS;
    const stats = computeStats(
      snap({
        createdMs,
        messageTimesMs: [daysAgo(2), daysAgo(10)],
        lastActivityMs: daysAgo(2),
      }),
    );

    expect(stats.windowDays).toBe(12);
    expect(stats.messages).toBe(2);
    expect(stats.previousMessages).toBeNull();
    expect(stats.lastMessageMs).toBe(daysAgo(2));
  });

  it("treats a 59-day-old channel as having no previous comparison", () => {
    const stats = computeStats(
      snap({
        createdMs: NOW - 59 * DAY_MS,
        messageTimesMs: [daysAgo(1)],
        lastActivityMs: daysAgo(1),
      }),
    );
    expect(stats.previousMessages).toBeNull();
  });

  it("treats a 60-day-old channel as having a previous comparison", () => {
    const createdMs = NOW - 60 * DAY_MS;
    const previous = createdMs + DAY_MS;
    const stats = computeStats(
      snap({
        createdMs,
        messageTimesMs: [daysAgo(1), previous],
        lastActivityMs: daysAgo(1),
      }),
    );
    expect(stats.previousMessages).toBe(1);
  });

  it("counts silence at start, middle and end of the window", () => {
    const stats = computeStats(
      snap({
        messageTimesMs: [daysAgo(20), daysAgo(18), daysAgo(1)],
        lastActivityMs: daysAgo(1),
      }),
    );

    // start gap: windowStart to 20 days ago = 10 days
    // middle gap: 20 days ago to 18 days ago = 2 days
    // middle gap: 18 days ago to 1 day ago = 17 days
    // end gap: 1 day ago to now = 1 day
    expect(stats.longestSilenceMs).toBe(17 * DAY_MS);
  });

  it("counts silence as the whole window when there are no window messages", () => {
    const stats = computeStats(
      snap({
        messageTimesMs: [daysAgo(45)],
        lastActivityMs: daysAgo(45),
      }),
    );
    expect(stats.messages).toBe(0);
    expect(stats.lastMessageMs).toBe(daysAgo(45));
    expect(stats.longestSilenceMs).toBe(30 * DAY_MS);
  });

  it("does not count time after a later thread reply as silent at the end of the window", () => {
    const stats = computeStats(
      snap({
        messageTimesMs: [daysAgo(25), daysAgo(2)],
        lastActivityMs: daysAgo(2),
      }),
    );

    // start: 5 days, message to reply: 23 days, reply to now: 2 days
    expect(stats.messages).toBe(2);
    expect(stats.longestSilenceMs).toBe(23 * DAY_MS);
    expect(stats.lastMessageMs).toBe(daysAgo(2));
  });

  it("counts thread reply timestamps as events in the window", () => {
    const stats = computeStats(
      snap({
        messageTimesMs: [daysAgo(5)],
        lastActivityMs: daysAgo(5),
      }),
    );
    expect(stats.messages).toBe(1);
    expect(stats.lastMessageMs).toBe(daysAgo(5));
    expect(stats.longestSilenceMs).toBe(25 * DAY_MS);
  });

  it("counts reply timestamps in messages, previous messages, last message, silence, and busiest time", () => {
    const nowMs = utc(2026, 4, 20, 20, 0);
    const replyTimes = [
      utc(2026, 4, 20, 10, 10),
      utc(2026, 4, 20, 10, 20),
      utc(2026, 4, 20, 10, 30),
      utc(2026, 4, 20, 11, 10),
      utc(2026, 4, 20, 11, 20),
      utc(2026, 4, 20, 12, 10),
    ];
    const olderChannelMessage = nowMs - 26 * DAY_MS;
    const previousChannel = nowMs - 50 * DAY_MS;
    const previousReply = nowMs - 45 * DAY_MS;
    const lastActivityMs = replyTimes[replyTimes.length - 1];

    const stats = computeStats(
      snapAt(nowMs, [
        previousChannel,
        previousReply,
        olderChannelMessage,
        ...replyTimes,
      ]),
      "UTC",
    );

    expect(stats.messages).toBe(7);
    expect(stats.previousMessages).toBe(2);
    expect(stats.lastMessageMs).toBe(lastActivityMs);
    expect(stats.longestSilenceMs).toBe(replyTimes[0] - olderChannelMessage);
    expect(stats.busiestStartHour).toBe(10);
  });

  it("includes messages exactly on the window boundary and excludes just before it", () => {
    const windowStart = NOW - 30 * DAY_MS;
    const stats = computeStats(
      snap({
        messageTimesMs: [windowStart, windowStart - 1],
        lastActivityMs: windowStart,
      }),
    );
    expect(stats.messages).toBe(1);
    expect(stats.previousMessages).toBe(1);
  });

  it("counts all channel messages in the window", () => {
    const stats = computeStats(
      snap({
        messageTimesMs: [daysAgo(1), daysAgo(2), daysAgo(3)],
        lastActivityMs: daysAgo(1),
      }),
    );
    expect(stats.messages).toBe(3);
    expect(stats.longestSilenceMs).toBe(27 * DAY_MS);
  });

  it("clamps windowDays to a minimum of 1 for a brand new channel", () => {
    const stats = computeStats(snap({ createdMs: NOW, nowMs: NOW }));
    expect(stats.windowDays).toBe(1);
    expect(stats.longestSilenceMs).toBe(0);
  });

  it("adds thread reply counts to messages and previous messages", () => {
    const nowMs = utc(2026, 4, 20, 12, 0);
    const windowStart = nowMs - 30 * DAY_MS;
    const previousStart = windowStart - 30 * DAY_MS;
    const stats = computeStats(
      snap({
        createdMs: previousStart,
        nowMs,
        messageTimesMs: [
          nowMs - 5 * DAY_MS,
          nowMs - 40 * DAY_MS,
          windowStart,
          previousStart,
        ],
        threadReplies: [
          { atMs: nowMs - 5 * DAY_MS, count: 4 },
          { atMs: nowMs - 40 * DAY_MS, count: 2 },
          { atMs: windowStart, count: 3 },
          { atMs: previousStart, count: 5 },
        ],
      }),
      "UTC",
    );

    expect(stats.messages).toBe(9);
    expect(stats.previousMessages).toBe(9);
  });

  it("uses counted thread replies in the score", () => {
    const nowMs = utc(2026, 4, 20, 12, 0);
    const createdMs = nowMs - 60 * DAY_MS;
    const last = nowMs - 2 * DAY_MS;
    const withoutCounts = buildReport(
      snap({ createdMs, nowMs, messageTimesMs: [last], lastActivityMs: last }),
      "UTC",
    );
    const withCounts = buildReport(
      snap({
        createdMs,
        nowMs,
        messageTimesMs: [last],
        threadReplies: [{ atMs: last, count: 29 }],
        lastActivityMs: last,
      }),
      "UTC",
    );

    expect(withoutCounts.stats.messages).toBe(1);
    expect(withCounts.stats.messages).toBe(30);
    expect(withCounts.score).toBeLessThan(withoutCounts.score);
  });

  it("uses only timestamps for last message, silence and busiest time", () => {
    const nowMs = utc(2026, 4, 20, 15, 0);
    const timestamps = [utc(2026, 4, 20, 10, 10), utc(2026, 4, 20, 10, 40)];
    const windowStart = nowMs - 30 * DAY_MS;
    const stats = computeStats(
      snap({
        nowMs,
        messageTimesMs: timestamps,
        threadReplies: [
          { atMs: utc(2026, 4, 5, 12, 0), count: 50 },
          { atMs: utc(2026, 4, 20, 14, 50), count: 50 },
        ],
        lastActivityMs: timestamps[timestamps.length - 1],
      }),
      "UTC",
    );

    expect(stats.messages).toBe(102);
    expect(stats.lastMessageMs).toBe(timestamps[timestamps.length - 1]);
    expect(stats.longestSilenceMs).toBe(timestamps[0] - windowStart);
    expect(stats.busiestStartHour).toBeNull();
  });

  it("counts replies on the thread start day and the latest reply on its own day", () => {
    const nowMs = utc(2026, 4, 20, 12, 0);
    const parentMs = nowMs - 31 * DAY_MS;
    const latestReplyMs = nowMs - 2 * DAY_MS;
    const stats = computeStats(
      snap({
        createdMs: nowMs - 100 * DAY_MS,
        nowMs,
        messageTimesMs: [parentMs, latestReplyMs],
        threadReplies: [{ atMs: parentMs, count: 3 }],
        lastActivityMs: latestReplyMs,
      }),
      "UTC",
    );

    expect(stats.messages).toBe(1);
    expect(stats.previousMessages).toBe(4);
    expect(stats.lastMessageMs).toBe(latestReplyMs);
    expect(stats.longestSilenceMs).toBe(latestReplyMs - (nowMs - 30 * DAY_MS));
    expect(stats.busiestStartHour).toBeNull();
  });
});

describe("scoreStats", () => {
  const base: ChannelStats = {
    windowDays: 30,
    lastMessageMs: NOW - DAY_MS,
    messages: 300,
    previousMessages: 0,
    longestSilenceMs: 0,
    busiestStartHour: null,
  };

  it("scores a quiet example using 55/45 curves", () => {
    const score = scoreStats(
      {
        windowDays: 30,
        lastMessageMs: NOW - 6 * DAY_MS,
        messages: 14,
        previousMessages: 61,
        longestSilenceMs: 9 * DAY_MS,
        busiestStartHour: null,
      },
      NOW,
    );
    expect(score).toBe(84);
  });

  it("scores no window messages and no in-window last activity as 100", () => {
    expect(
      scoreStats(
        {
          windowDays: 30,
          lastMessageMs: NOW - 40 * DAY_MS,
          messages: 0,
          previousMessages: 0,
          longestSilenceMs: 30 * DAY_MS,
          busiestStartHour: null,
        },
        NOW,
      ),
    ).toBe(100);
    expect(
      scoreStats(
        {
          windowDays: 30,
          lastMessageMs: null,
          messages: 0,
          previousMessages: 0,
          longestSilenceMs: 30 * DAY_MS,
          busiestStartHour: null,
        },
        NOW,
      ),
    ).toBe(100);
  });

  it("scores a busy channel as 0", () => {
    expect(scoreStats(base, NOW)).toBe(0);
  });

  it("uses the time-since-last curve for 55% of the score", () => {
    expect(scoreStats({ ...base, lastMessageMs: NOW - 1 * DAY_MS }, NOW)).toBe(0);
    expect(scoreStats({ ...base, lastMessageMs: NOW - 0.5 * DAY_MS }, NOW)).toBe(0);
    expect(scoreStats({ ...base, lastMessageMs: NOW - 4 * DAY_MS }, NOW)).toBe(28);
    expect(scoreStats({ ...base, lastMessageMs: NOW - 7 * DAY_MS }, NOW)).toBe(55);
    expect(scoreStats({ ...base, lastMessageMs: NOW - 30 * DAY_MS }, NOW)).toBe(55);
  });

  it("uses the messages-per-day curve for 45% of the score", () => {
    expect(scoreStats({ ...base, messages: 300 }, NOW)).toBe(0); // 10/day
    expect(scoreStats({ ...base, messages: 600 }, NOW)).toBe(0); // 20/day
    expect(scoreStats({ ...base, messages: 30 }, NOW)).toBe(32); // 1/day
    expect(scoreStats({ ...base, messages: 0 }, NOW)).toBe(100);
  });

  it("uses the normal formula when a thread reply is in the window", () => {
    expect(
      scoreStats(
        { ...base, messages: 1, lastMessageMs: NOW - 1 * DAY_MS },
        NOW,
      ),
    ).toBe(44);
    expect(
      scoreStats(
        { ...base, messages: 1, lastMessageMs: NOW - 4 * DAY_MS },
        NOW,
      ),
    ).toBe(72);
  });

  it("uses windowDays for message rate scaling", () => {
    const score = scoreStats(
      { ...base, windowDays: 12, messages: 120 },
      NOW,
    );
    expect(score).toBe(0);
  });
});

describe("verdictFor", () => {
  it("maps verdict edges", () => {
    expect(verdictFor(0)).toBe("gale");
    expect(verdictFor(24)).toBe("gale");
    expect(verdictFor(25)).toBe("breezy");
    expect(verdictFor(49)).toBe("breezy");
    expect(verdictFor(50)).toBe("barely a breeze");
    expect(verdictFor(79)).toBe("barely a breeze");
    expect(verdictFor(80)).toBe("dead calm");
    expect(verdictFor(100)).toBe("dead calm");
  });
});

describe("buildReport", () => {
  it("builds a report from message timestamps", () => {
    const windowStart = NOW - 30 * DAY_MS;
    const windowMessages = [
      9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 22, 24,
    ].map((day) => windowStart + day * DAY_MS);
    const previousMessages = Array.from(
      { length: 61 },
      (_, i) => windowStart - 30 * DAY_MS + i * 0.4 * DAY_MS,
    );

    const report = buildReport(
      snap({
        messageTimesMs: [...previousMessages, ...windowMessages],
        lastActivityMs: windowStart + 24 * DAY_MS,
      }),
      "UTC",
    );

    expect(report.channelName).toBe("random");
    expect(report.nowMs).toBe(NOW);
    expect(report.score).toBe(84);
    expect(report.verdict).toBe("dead calm");
    expect(report.timeZone).toBe("UTC");
    expect(report.stats.busiestStartHour).toBe(0);
  });

  it("builds a report from a thread reply timestamp", () => {
    const report = buildReport(
      snap({
        messageTimesMs: [NOW - 2 * DAY_MS],
        lastActivityMs: NOW - 2 * DAY_MS,
      }),
      "UTC",
    );
    expect(report.stats.messages).toBe(1);
    expect(report.stats.lastMessageMs).toBe(NOW - 2 * DAY_MS);
    expect(report.score).toBe(54);
    expect(report.verdict).toBe("barely a breeze");
  });
});

describe("busiestStartHour", () => {
  it("finds the busiest 3 consecutive local hours", () => {
    const nowMs = utc(2026, 4, 20, 13, 0);
    const messages = [
      utc(2026, 4, 20, 6, 10),
      utc(2026, 4, 20, 6, 20),
      utc(2026, 4, 20, 7, 10),
      utc(2026, 4, 20, 7, 20),
      utc(2026, 4, 20, 8, 10),
      utc(2026, 4, 19, 12, 0),
      utc(2026, 4, 19, 12, 30),
      utc(2026, 4, 18, 3, 0),
    ];
    const stats = computeStats(snapAt(nowMs, messages), "Asia/Shanghai");
    expect(stats.busiestStartHour).toBe(14);
  });

  it("wraps the 3 hours past midnight", () => {
    const nowMs = utc(2026, 4, 20, 15, 0);
    const messages = [
      utc(2026, 4, 19, 23, 10),
      utc(2026, 4, 19, 23, 20),
      utc(2026, 4, 19, 23, 30),
      utc(2026, 4, 20, 0, 10),
      utc(2026, 4, 20, 0, 20),
      utc(2026, 4, 20, 0, 30),
      utc(2026, 4, 20, 1, 10),
      utc(2026, 4, 20, 1, 20),
      utc(2026, 4, 20, 1, 30),
      utc(2026, 4, 19, 12, 0),
    ];
    const stats = computeStats(snapAt(nowMs, messages), "UTC");
    expect(stats.busiestStartHour).toBe(23);
  });

  it("breaks ties with the lowest start hour", () => {
    const nowMs = utc(2026, 4, 20, 23, 0);
    const messages = [
      utc(2026, 4, 20, 10, 10),
      utc(2026, 4, 20, 10, 20),
      utc(2026, 4, 20, 11, 10),
      utc(2026, 4, 20, 11, 20),
      utc(2026, 4, 20, 12, 10),
      utc(2026, 4, 20, 12, 20),
      utc(2026, 4, 20, 20, 10),
      utc(2026, 4, 20, 20, 20),
      utc(2026, 4, 20, 21, 10),
      utc(2026, 4, 20, 21, 20),
      utc(2026, 4, 20, 22, 10),
      utc(2026, 4, 20, 22, 20),
    ];
    const stats = computeStats(snapAt(nowMs, messages), "UTC");
    expect(stats.busiestStartHour).toBe(10);
  });

  it("returns null with fewer than 5 messages in the window", () => {
    const nowMs = utc(2026, 4, 20, 15, 0);
    const messages = [
      utc(2026, 4, 20, 10, 10),
      utc(2026, 4, 20, 10, 20),
      utc(2026, 4, 20, 10, 30),
      utc(2026, 4, 20, 10, 40),
    ];
    const stats = computeStats(snapAt(nowMs, messages), "UTC");
    expect(stats.busiestStartHour).toBeNull();
  });

  it("uses exactly 5 messages in the window", () => {
    const nowMs = utc(2026, 4, 20, 15, 0);
    const messages = [
      utc(2026, 4, 20, 10, 10),
      utc(2026, 4, 20, 10, 20),
      utc(2026, 4, 20, 10, 30),
      utc(2026, 4, 20, 10, 40),
      utc(2026, 4, 20, 10, 50),
    ];
    const stats = computeStats(snapAt(nowMs, messages), "UTC");
    expect(stats.busiestStartHour).not.toBeNull();
  });

  it("ignores messages outside the current window", () => {
    const nowMs = utc(2026, 4, 20, 15, 0);
    const old = Array.from({ length: 10 }, (_, i) => utc(2026, 3, 1, 20, i));
    const future = utc(2026, 4, 20, 21, 30);
    const current = [
      utc(2026, 4, 20, 10, 10),
      utc(2026, 4, 20, 10, 20),
      utc(2026, 4, 20, 10, 30),
      utc(2026, 4, 20, 10, 40),
      utc(2026, 4, 20, 10, 50),
    ];
    const stats = computeStats(snapAt(nowMs, [...old, future, ...current]), "UTC");
    expect(stats.messages).toBe(5);
    expect(stats.busiestStartHour).toBe(8);
  });

  it("handles a half-hour timezone", () => {
    const nowMs = utc(2026, 4, 20, 15, 0);
    const messages = [
      utc(2026, 4, 20, 11, 45),
      utc(2026, 4, 20, 11, 50),
      utc(2026, 4, 20, 12, 35),
      utc(2026, 4, 20, 12, 40),
      utc(2026, 4, 20, 12, 50),
      utc(2026, 4, 20, 13, 35),
      utc(2026, 4, 20, 13, 40),
      utc(2026, 4, 20, 7, 35),
    ];
    const stats = computeStats(snapAt(nowMs, messages), "Asia/Kolkata");
    expect(stats.busiestStartHour).toBe(17);
  });

  it("handles the spring forward daylight saving change", () => {
    const nowMs = utc(2026, 3, 8, 15, 0);
    const messages = [
      utc(2026, 3, 8, 5, 10),
      utc(2026, 3, 8, 6, 10),
      utc(2026, 3, 8, 7, 10),
      utc(2026, 3, 8, 7, 20),
      utc(2026, 3, 8, 7, 30),
      utc(2026, 3, 8, 7, 40),
      utc(2026, 3, 8, 9, 10),
      utc(2026, 3, 8, 9, 20),
      utc(2026, 3, 8, 9, 30),
      utc(2026, 3, 8, 9, 40),
    ];
    const stats = computeStats(snapAt(nowMs, messages), "America/New_York");
    expect(stats.busiestStartHour).toBe(3);
  });

  it("handles the fall back daylight saving change", () => {
    const nowMs = utc(2026, 11, 2, 5, 0);
    const messages = [
      utc(2026, 11, 1, 5, 10),
      utc(2026, 11, 1, 5, 20),
      utc(2026, 11, 1, 5, 30),
      utc(2026, 11, 1, 6, 10),
      utc(2026, 11, 1, 6, 20),
      utc(2026, 11, 1, 6, 30),
      utc(2026, 11, 2, 4, 0),
    ];
    const stats = computeStats(snapAt(nowMs, messages), "America/New_York");
    expect(stats.busiestStartHour).toBe(23);
  });
});
