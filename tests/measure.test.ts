import { describe, expect, it } from "bun:test";
import { buildReport, computeStats, scoreStats, verdictFor } from "../src/measure.js";
import { DAY_MS, type ChannelSnapshot } from "../src/types.js";

const NOW = 10_000 * DAY_MS;

function snap(overrides: Partial<ChannelSnapshot> = {}): ChannelSnapshot {
  return {
    channelName: "random",
    createdMs: 0,
    nowMs: NOW,
    humanMemberIds: ["u1", "u2", "u3"],
    messages: [],
    ...overrides,
  };
}

function msg(
  tsDaysAgo: number,
  userId = "u1",
  opts: { isReply?: boolean; hasOtherHumanReply?: boolean } = {},
) {
  return {
    tsMs: NOW - tsDaysAgo * DAY_MS,
    userId,
    isReply: opts.isReply ?? false,
    hasOtherHumanReply: opts.hasOtherHumanReply ?? false,
  };
}

describe("computeStats", () => {
  it("computes the spec example inputs", () => {
    const windowStart = NOW - 30 * DAY_MS;
    const members = Array.from({ length: 48 }, (_, i) => `u${i + 1}`);
    const windowMessages = [
      { tsMs: windowStart + 9 * DAY_MS, userId: "u1", isReply: false, hasOtherHumanReply: false },
      { tsMs: windowStart + 10 * DAY_MS, userId: "u2", isReply: false, hasOtherHumanReply: false },
      { tsMs: windowStart + 11 * DAY_MS, userId: "u3", isReply: false, hasOtherHumanReply: true },
      { tsMs: windowStart + 12 * DAY_MS, userId: "u1", isReply: false, hasOtherHumanReply: true },
      { tsMs: windowStart + 13 * DAY_MS, userId: "u2", isReply: false, hasOtherHumanReply: false },
      { tsMs: windowStart + 14 * DAY_MS, userId: "u3", isReply: false, hasOtherHumanReply: false },
      { tsMs: windowStart + 15 * DAY_MS, userId: "u1", isReply: false, hasOtherHumanReply: false },
      { tsMs: windowStart + 16 * DAY_MS, userId: "u2", isReply: false, hasOtherHumanReply: false },
      { tsMs: windowStart + 17 * DAY_MS, userId: "u3", isReply: false, hasOtherHumanReply: false },
      { tsMs: windowStart + 18 * DAY_MS, userId: "u1", isReply: false, hasOtherHumanReply: false },
      { tsMs: windowStart + 19 * DAY_MS, userId: "u2", isReply: false, hasOtherHumanReply: false },
      { tsMs: windowStart + 20 * DAY_MS, userId: "u3", isReply: false, hasOtherHumanReply: false },
      { tsMs: windowStart + 22 * DAY_MS, userId: "u1", isReply: false, hasOtherHumanReply: true },
      { tsMs: windowStart + 24 * DAY_MS, userId: "u2", isReply: false, hasOtherHumanReply: false },
    ];
    const previousMessages = Array.from({ length: 61 }, (_, i) => ({
      tsMs: windowStart - 30 * DAY_MS + i * 0.4 * DAY_MS,
      userId: "u4",
      isReply: false,
      hasOtherHumanReply: false,
    }));

    const stats = computeStats(
      snap({ humanMemberIds: members, messages: [...previousMessages, ...windowMessages] }),
    );

    expect(stats.windowDays).toBe(30);
    expect(stats.lastMessageMs).toBe(windowStart + 24 * DAY_MS);
    expect(stats.messages).toBe(14);
    expect(stats.previousMessages).toBe(61);
    expect(stats.talkers).toBe(3);
    expect(stats.members).toBe(48);
    expect(stats.replyRate).toBeCloseTo(3 / 14);
    expect(stats.longestSilenceMs).toBe(9 * DAY_MS);
  });

  it("uses a 12-day-old channel window and omits previous comparison", () => {
    const createdMs = NOW - 12 * DAY_MS;
    const stats = computeStats(
      snap({
        createdMs,
        messages: [msg(2, "u1"), msg(10, "u2")],
      }),
    );

    expect(stats.windowDays).toBe(12);
    expect(stats.messages).toBe(2);
    expect(stats.previousMessages).toBeNull();
    expect(stats.lastMessageMs).toBe(NOW - 2 * DAY_MS);
  });

  it("treats a 59-day-old channel as having no previous comparison", () => {
    const stats = computeStats(snap({ createdMs: NOW - 59 * DAY_MS, messages: [msg(1, "u1")] }));
    expect(stats.previousMessages).toBeNull();
  });

  it("treats a 60-day-old channel as having a previous comparison", () => {
    const createdMs = NOW - 60 * DAY_MS;
    const previous = { tsMs: createdMs + DAY_MS, userId: "u1", isReply: false, hasOtherHumanReply: false };
    const stats = computeStats(snap({ createdMs, messages: [msg(1, "u1"), previous] }));
    expect(stats.previousMessages).toBe(1);
  });

  it("counts silence at start, middle and end of the window", () => {
    const stats = computeStats(
      snap({
        messages: [msg(20, "u1"), msg(18, "u2"), msg(1, "u3")],
      }),
    );

    // start gap: windowStart to 20 days ago = 10 days
    // middle gap: 20 days ago to 18 days ago = 2 days
    // middle gap: 18 days ago to 1 day ago = 17 days
    // end gap: 1 day ago to now = 1 day
    expect(stats.longestSilenceMs).toBe(17 * DAY_MS);
  });

  it("counts silence as the whole window when there are no window messages", () => {
    const stats = computeStats(snap({ messages: [msg(45, "u1")] }));
    expect(stats.messages).toBe(0);
    expect(stats.lastMessageMs).toBe(NOW - 45 * DAY_MS);
    expect(stats.longestSilenceMs).toBe(30 * DAY_MS);
  });

  it("ignores authors who left the channel for talkers", () => {
    const stats = computeStats(
      snap({
        humanMemberIds: ["u1"],
        messages: [msg(1, "u1"), msg(2, "left-user"), msg(3, "u1")],
      }),
    );
    expect(stats.talkers).toBe(1);
    expect(stats.messages).toBe(3);
  });

  it("includes messages exactly on the window boundary and excludes just before it", () => {
    const windowStart = NOW - 30 * DAY_MS;
    const stats = computeStats(
      snap({
        createdMs: 0,
        messages: [
          { tsMs: windowStart, userId: "u1", isReply: false, hasOtherHumanReply: false },
          { tsMs: windowStart - 1, userId: "u2", isReply: false, hasOtherHumanReply: false },
        ],
      }),
    );
    expect(stats.messages).toBe(1);
    expect(stats.previousMessages).toBe(1);
  });

  it("counts replies in messages but not in replyRate denominator", () => {
    const stats = computeStats(
      snap({
        messages: [
          msg(1, "u1", { isReply: false, hasOtherHumanReply: true }),
          msg(2, "u2", { isReply: true, hasOtherHumanReply: false }),
          msg(3, "u3", { isReply: false, hasOtherHumanReply: false }),
        ],
      }),
    );
    expect(stats.messages).toBe(3);
    expect(stats.replyRate).toBeCloseTo(1 / 2);
  });

  it("returns null replyRate when the window has no top-level messages", () => {
    const stats = computeStats(snap({ messages: [msg(1, "u1", { isReply: true })] }));
    expect(stats.messages).toBe(1);
    expect(stats.replyRate).toBeNull();
  });

  it("clamps windowDays to a minimum of 1 for a brand new channel", () => {
    const stats = computeStats(snap({ createdMs: NOW, nowMs: NOW, messages: [] }));
    expect(stats.windowDays).toBe(1);
    expect(stats.longestSilenceMs).toBe(0);
  });
});

describe("scoreStats", () => {
  const base = {
    windowDays: 30,
    lastMessageMs: NOW - DAY_MS,
    messages: 300,
    previousMessages: 0,
    talkers: 48,
    members: 48,
    replyRate: 1,
    longestSilenceMs: 0,
  };

  it("scores the spec example as 78", () => {
    const score = scoreStats(
      {
        windowDays: 30,
        lastMessageMs: NOW - 6 * DAY_MS,
        messages: 14,
        previousMessages: 61,
        talkers: 3,
        members: 48,
        replyRate: 3 / 14,
        longestSilenceMs: 9 * DAY_MS,
      },
      NOW,
    );
    expect(score).toBe(78);
  });

  it("scores no window messages as 100", () => {
    const score = scoreStats(
      {
        windowDays: 30,
        lastMessageMs: NOW - 40 * DAY_MS,
        messages: 0,
        previousMessages: 0,
        talkers: 0,
        members: 48,
        replyRate: null,
        longestSilenceMs: 30 * DAY_MS,
      },
      NOW,
    );
    expect(score).toBe(100);
  });

  it("scores a busy channel as 0", () => {
    const score = scoreStats(base, NOW);
    expect(score).toBe(0);
  });

  it("handles each score part at and beyond both ends", () => {
    // time since last: <=1 day => 0 contribution, >=7 days => full
    expect(scoreStats({ ...base, lastMessageMs: NOW - 1 * DAY_MS }, NOW)).toBe(0);
    expect(scoreStats({ ...base, lastMessageMs: NOW - 0.5 * DAY_MS }, NOW)).toBe(0);
    expect(
      scoreStats(
        { ...base, lastMessageMs: NOW - 7 * DAY_MS, messages: 300, talkers: 48, replyRate: 1 },
        NOW,
      ),
    ).toBe(35);
    expect(
      scoreStats(
        { ...base, lastMessageMs: NOW - 30 * DAY_MS, messages: 300, talkers: 48, replyRate: 1 },
        NOW,
      ),
    ).toBe(35);

    // messages per day: 10+ per day => 0, 0 => full
    const tenPerDay = { ...base, messages: 300 }; // 10/day over 30 days
    expect(scoreStats(tenPerDay, NOW)).toBe(0);
    const twentyPerDay = { ...base, messages: 600 };
    expect(scoreStats(twentyPerDay, NOW)).toBe(0);
    const zeroMsgs = { ...base, messages: 0, lastMessageMs: NOW - 1 * DAY_MS, replyRate: 1 };
    // no window messages case is special overall (100) per spec, but scoreStats should still be sane;
    // spec says "No human messages in the window scores 100" - buildReport/scoreStats must honor it.
    expect(scoreStats({ ...base, messages: 0, replyRate: null, talkers: 0 }, NOW)).toBe(100);

    // share of members talking: >=25% => 0, 0% => full
    expect(scoreStats({ ...base, talkers: 12, members: 48 }, NOW)).toBe(0); // 25%
    expect(scoreStats({ ...base, talkers: 24, members: 48 }, NOW)).toBe(0); // 50%
    expect(scoreStats({ ...base, talkers: 0, members: 48 }, NOW)).toBe(20);
    expect(scoreStats({ ...base, talkers: 0, members: 0 }, NOW)).toBe(20); // 0 members counts as dead

    // reply rate: >=50% => 0, 0% => full, null => full
    expect(scoreStats({ ...base, replyRate: 0.5 }, NOW)).toBe(0);
    expect(scoreStats({ ...base, replyRate: 0.9 }, NOW)).toBe(0);
    expect(scoreStats({ ...base, replyRate: 0 }, NOW)).toBe(15);
    expect(scoreStats({ ...base, replyRate: null }, NOW)).toBe(15);
  });

  it("uses windowDays for message rate scaling", () => {
    // 10 messages per day over a 12 day window should be lively (0 for that part)
    const score = scoreStats(
      { ...base, windowDays: 12, messages: 120, talkers: 12, members: 48 },
      NOW,
    );
    // time 0 + msgs 0 + talkers 0 (100% >=25%) + reply 0 = 0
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
  it("builds the spec example report", () => {
    const windowStart = NOW - 30 * DAY_MS;
    const members = Array.from({ length: 48 }, (_, i) => `u${i + 1}`);
    const windowMessages = [
      { tsMs: windowStart + 9 * DAY_MS, userId: "u1", isReply: false, hasOtherHumanReply: false },
      { tsMs: windowStart + 10 * DAY_MS, userId: "u2", isReply: false, hasOtherHumanReply: false },
      { tsMs: windowStart + 11 * DAY_MS, userId: "u3", isReply: false, hasOtherHumanReply: true },
      { tsMs: windowStart + 12 * DAY_MS, userId: "u1", isReply: false, hasOtherHumanReply: true },
      { tsMs: windowStart + 13 * DAY_MS, userId: "u2", isReply: false, hasOtherHumanReply: false },
      { tsMs: windowStart + 14 * DAY_MS, userId: "u3", isReply: false, hasOtherHumanReply: false },
      { tsMs: windowStart + 15 * DAY_MS, userId: "u1", isReply: false, hasOtherHumanReply: false },
      { tsMs: windowStart + 16 * DAY_MS, userId: "u2", isReply: false, hasOtherHumanReply: false },
      { tsMs: windowStart + 17 * DAY_MS, userId: "u3", isReply: false, hasOtherHumanReply: false },
      { tsMs: windowStart + 18 * DAY_MS, userId: "u1", isReply: false, hasOtherHumanReply: false },
      { tsMs: windowStart + 19 * DAY_MS, userId: "u2", isReply: false, hasOtherHumanReply: false },
      { tsMs: windowStart + 20 * DAY_MS, userId: "u3", isReply: false, hasOtherHumanReply: false },
      { tsMs: windowStart + 22 * DAY_MS, userId: "u1", isReply: false, hasOtherHumanReply: true },
      { tsMs: windowStart + 24 * DAY_MS, userId: "u2", isReply: false, hasOtherHumanReply: false },
    ];
    const previousMessages = Array.from({ length: 61 }, (_, i) => ({
      tsMs: windowStart - 30 * DAY_MS + i * 0.4 * DAY_MS,
      userId: "u4",
      isReply: false,
      hasOtherHumanReply: false,
    }));

    const report = buildReport(
      snap({ humanMemberIds: members, messages: [...previousMessages, ...windowMessages] }),
    );

    expect(report.channelName).toBe("random");
    expect(report.nowMs).toBe(NOW);
    expect(report.score).toBe(78);
    expect(report.verdict).toBe("barely a breeze");
  });
});
