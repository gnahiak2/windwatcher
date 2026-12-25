import { describe, it, expect } from "bun:test";
import { formatReport, HELP_TEXT } from "../src/format.js";
import type { Report } from "../src/types.js";

const DAY_MS = 86_400_000;

interface ReportOverrides {
  channelName?: string;
  nowMs?: number;
  windowDays?: number;
  lastMessageMs?: number | null;
  messages?: number;
  previousMessages?: number | null;
  longestSilenceMs?: number;
  busiestStartHour?: number | null;
  score?: number;
  verdict?: Report["verdict"];
  timeZone?: string;
}

function report(overrides: ReportOverrides = {}): Report {
  return {
    channelName: overrides.channelName ?? "random",
    nowMs: overrides.nowMs ?? 1_700_000_000_000,
    stats: {
      windowDays: overrides.windowDays ?? 30,
      lastMessageMs:
        overrides.lastMessageMs === undefined
          ? 1_699_481_600_000
          : overrides.lastMessageMs,
      messages: overrides.messages ?? 14,
      previousMessages:
        overrides.previousMessages === undefined ? 61 : overrides.previousMessages,
      longestSilenceMs: overrides.longestSilenceMs ?? 9 * DAY_MS,
      busiestStartHour:
        overrides.busiestStartHour === undefined ? 14 : overrides.busiestStartHour,
    },
    score: overrides.score ?? 78,
    verdict: overrides.verdict ?? "barely a breeze",
    timeZone: overrides.timeZone ?? "UTC",
  };
}

describe("formatReport", () => {
  it("formats the report layout exactly", () => {
    const expected = [
      "🍃 #random: barely a breeze (=-ω-=)",
      "deadness 78/100 · last 30 days",
      "a teeny tiny draft. i'm keeping my blanket",
      "",
      "```",
      "last peep            6 days ago (nov 8, 22:13)",
      "zoomies o'clock      14:00-17:00 (UTC)",
      "messages             14 (was 61 the month before)",
      "longest nap          9 days",
      "```",
    ].join("\n");

    expect(formatReport(report())).toBe(expected);
  });

  it("keeps the four rows aligned and drops the removed rows", () => {
    const formatted = formatReport(report());
    const lines = formatted.split("\n");
    const firstFence = lines.indexOf("```");
    const secondFence = lines.indexOf("```", firstFence + 1);
    const rows = lines.slice(firstFence + 1, secondFence);

    expect(rows.map((line) => line.slice(0, 21).trimEnd())).toEqual([
      "last peep",
      "zoomies o'clock",
      "messages",
      "longest nap",
    ]);
    for (const row of rows) {
      expect(row.slice(21).length).toBeGreaterThan(0);
      expect(row.slice(21).startsWith(" ")).toBe(false);
    }
    expect(formatted).not.toContain("people talking");
    expect(formatted).not.toContain("messages with reply");
    expect(formatted).not.toContain("last human message");
  });

  it("gale uses 💨", () => {
    expect(
      formatReport(
        report({
          channelName: "general",
          lastMessageMs: 1_699_913_600_000,
          messages: 100,
          previousMessages: 100,
          longestSilenceMs: 0,
          score: 10,
          verdict: "gale",
        }),
      ),
    ).toContain("💨 #general: gale (=^o^=)");
  });

  it("breezy uses 🌬️", () => {
    expect(
      formatReport(
        report({
          channelName: "general",
          lastMessageMs: 1_699_913_600_000,
          messages: 100,
          previousMessages: 100,
          longestSilenceMs: 0,
          score: 30,
          verdict: "breezy",
        }),
      ),
    ).toContain("🌬️ #general: breezy (=^･ω･^=)");
  });

  it("dead calm uses 🪦", () => {
    expect(
      formatReport(
        report({
          channelName: "archived",
          lastMessageMs: null,
          messages: 0,
          previousMessages: 0,
          longestSilenceMs: 30 * DAY_MS,
          score: 100,
          verdict: "dead calm",
        }),
      ),
    ).toContain("🪦 #archived: dead calm (=x ω x=)");
  });

  it("windowDays singular when 1", () => {
    const formatted = formatReport(
      report({
        channelName: "new",
        windowDays: 1,
        lastMessageMs: 1_699_913_600_000,
        messages: 5,
        previousMessages: null,
        longestSilenceMs: 12 * 60 * 60 * 1000,
        score: 40,
        verdict: "breezy",
      }),
    );
    expect(formatted).toContain("last 1 day");
  });

  it("duration in hours", () => {
    const formatted = formatReport(
      report({
        channelName: "test",
        lastMessageMs: 1_699_996_400_000, // 1 hour ago
        messages: 10,
        previousMessages: 10,
        longestSilenceMs: 60 * 60 * 1000,
        score: 20,
        verdict: "gale",
      }),
    );
    expect(formatted).toContain("1 hour ago");
  });

  it("duration in minutes", () => {
    const formatted = formatReport(
      report({
        channelName: "test",
        lastMessageMs: 1_699_998_200_000, // 30 minutes ago
        messages: 10,
        previousMessages: 10,
        longestSilenceMs: 30 * 60 * 1000,
        score: 20,
        verdict: "gale",
      }),
    );
    expect(formatted).toContain("30 minutes ago");
  });

  it("just now for under a minute", () => {
    const formatted = formatReport(
      report({
        channelName: "test",
        lastMessageMs: 1_699_999_970_000, // 30 seconds ago
        messages: 10,
        previousMessages: 10,
        longestSilenceMs: 30 * 1000,
        score: 20,
        verdict: "gale",
      }),
    );
    expect(formatted).toContain("just now");
  });

  it("no message in last 60 days", () => {
    const formatted = formatReport(
      report({
        channelName: "silent",
        lastMessageMs: null,
        messages: 0,
        previousMessages: 50,
        longestSilenceMs: 30 * DAY_MS,
        score: 100,
        verdict: "dead calm",
      }),
    );
    expect(formatted).toContain("none in the last 60 days");
  });

  it("none yet when channel under 60 days", () => {
    const formatted = formatReport(
      report({
        channelName: "brandnew",
        windowDays: 10,
        lastMessageMs: null,
        messages: 0,
        previousMessages: null,
        longestSilenceMs: 10 * DAY_MS,
        score: 100,
        verdict: "dead calm",
      }),
    );
    expect(formatted).toContain("none yet");
  });

  it("omits previous messages when null", () => {
    const formatted = formatReport(
      report({
        channelName: "new",
        windowDays: 15,
        lastMessageMs: 1_699_900_000_000,
        messages: 5,
        previousMessages: null,
        longestSilenceMs: DAY_MS,
        score: 50,
        verdict: "barely a breeze",
      }),
    );
    expect(formatted).not.toContain("(was");
    expect(formatted).toContain("messages             5");
  });

  it("singular 1 day", () => {
    const formatted = formatReport(
      report({
        channelName: "test",
        lastMessageMs: 1_699_913_600_000, // 1 day ago
        messages: 10,
        previousMessages: 10,
        longestSilenceMs: DAY_MS,
        score: 20,
        verdict: "gale",
      }),
    );
    expect(formatted).toContain("1 day ago");
  });

  it("singular 1 hour", () => {
    const formatted = formatReport(
      report({
        channelName: "test",
        lastMessageMs: 1_699_996_400_000,
        messages: 10,
        previousMessages: 10,
        longestSilenceMs: 60 * 60 * 1000,
        score: 20,
        verdict: "gale",
      }),
    );
    expect(formatted).toContain("1 hour");
  });

  it("singular 1 minute", () => {
    const formatted = formatReport(
      report({
        channelName: "test",
        lastMessageMs: 1_699_999_940_000,
        messages: 10,
        previousMessages: 10,
        longestSilenceMs: 60 * 1000,
        score: 20,
        verdict: "gale",
      }),
    );
    expect(formatted).toContain("1 minute");
  });

  it("rounds 11.734 to last 12 days", () => {
    const formatted = formatReport(
      report({
        windowDays: 11.734,
        lastMessageMs: 1_699_913_600_000,
        messages: 10,
        previousMessages: 10,
        longestSilenceMs: 60 * 60 * 1000,
        score: 20,
        verdict: "gale",
      }),
    );
    expect(formatted).toContain("last 12 days");
  });

  it("rounds 1.3 to last 1 day", () => {
    const formatted = formatReport(
      report({
        windowDays: 1.3,
        lastMessageMs: 1_699_913_600_000,
        messages: 10,
        previousMessages: 10,
        longestSilenceMs: 60 * 60 * 1000,
        score: 20,
        verdict: "gale",
      }),
    );
    expect(formatted).toContain("last 1 day");
  });

  it("shows last message just now when under a minute", () => {
    const formatted = formatReport(
      report({
        channelName: "random",
        lastMessageMs: 1_699_999_970_000, // 30 seconds ago
        messages: 10,
        previousMessages: 10,
        longestSilenceMs: 60 * 60 * 1000,
        score: 20,
        verdict: "gale",
      }),
    );
    expect(formatted).toContain("last peep            just now");
    expect(formatted).not.toContain("just now ago");
  });

  it("shows longest silence under a minute", () => {
    const formatted = formatReport(
      report({
        channelName: "random",
        lastMessageMs: 1_699_913_600_000,
        messages: 10,
        previousMessages: 10,
        longestSilenceMs: 30 * 1000,
        score: 20,
        verdict: "gale",
      }),
    );
    expect(formatted).toContain("longest nap          under a minute");
    expect(formatted).not.toContain("longest nap          just now");
  });

  it("adds # to bare channel name random", () => {
    expect(formatReport(report({ channelName: "random" }))).toContain(
      "🍃 #random: barely a breeze (=-ω-=)",
    );
  });

  it("adds # to bare channel name general", () => {
    const formatted = formatReport(
      report({
        channelName: "general",
        lastMessageMs: 1_699_913_600_000,
        messages: 100,
        previousMessages: 100,
        longestSilenceMs: 0,
        score: 10,
        verdict: "gale",
      }),
    );
    expect(formatted).toContain("💨 #general: gale (=^o^=)");
  });

  it("shows the local date and time on the last message line", () => {
    const nowMs = Date.UTC(2023, 11, 25, 6, 32);
    const lastMessageMs = Date.UTC(2023, 11, 23, 6, 32);
    const formatted = formatReport(
      report({ nowMs, lastMessageMs, timeZone: "Asia/Shanghai" }),
    );
    expect(formatted).toContain("last peep            2 days ago (dec 23, 14:32)");
  });

  it("shows the local date and time after just now", () => {
    const nowMs = Date.UTC(2024, 0, 5, 3, 7, 30);
    const formatted = formatReport(
      report({ nowMs, lastMessageMs: nowMs - 30_000, timeZone: "UTC" }),
    );
    expect(formatted).toContain("last peep            just now (jan 5, 03:07)");
  });

  it("uses 00:00 for local midnight", () => {
    const nowMs = Date.UTC(2024, 0, 5, 0, 0, 30);
    const formatted = formatReport(
      report({ nowMs, lastMessageMs: nowMs - 10_000, timeZone: "UTC" }),
    );
    expect(formatted).toContain("last peep            just now (jan 5, 00:00)");
  });

  it("adds nothing to the last message line when there is no message", () => {
    const formatted = formatReport(
      report({
        lastMessageMs: null,
        previousMessages: 50,
        timeZone: "Asia/Shanghai",
      }),
    );
    expect(formatted).toContain("last peep            none in the last 60 days\n");
  });

  it("formats the busiest time with the timezone", () => {
    const formatted = formatReport(
      report({ busiestStartHour: 14, timeZone: "Asia/Shanghai" }),
    );
    expect(formatted).toContain("zoomies o'clock      14:00-17:00 (Asia/Shanghai)");
  });

  it("wraps the busiest time end past midnight", () => {
    const formatted = formatReport(
      report({ busiestStartHour: 22, timeZone: "Asia/Shanghai" }),
    );
    expect(formatted).toContain("zoomies o'clock      22:00-01:00 (Asia/Shanghai)");
  });

  it("shows not enough messages yet when the busiest hour is null", () => {
    const formatted = formatReport(
      report({ busiestStartHour: null, timeZone: "Asia/Shanghai" }),
    );
    expect(formatted).toContain("zoomies o'clock      not enough messages yet");
    expect(formatted).not.toContain("not enough messages yet (");
  });

  it("puts the busiest time row directly after the last message row", () => {
    const lines = formatReport(
      report({ busiestStartHour: 14, timeZone: "Asia/Shanghai" }),
    ).split("\n");
    const lastIndex = lines.findIndex((line) => line.startsWith("last peep"));
    expect(lines[lastIndex + 1]).toBe(
      "zoomies o'clock      14:00-17:00 (Asia/Shanghai)",
    );
  });

  it("uses a given description in place of the quip and keeps everything else", () => {
    const base = formatReport(report());
    const withDescription = formatReport(report(), "a deranged gemini forecast.");

    expect(withDescription).toBe(
      base.replace(
        "a teeny tiny draft. i'm keeping my blanket",
        "a deranged gemini forecast.",
      ),
    );
    expect(withDescription.split("\n")[2]).toBe("a deranged gemini forecast.");
  });

  it("keeps the built-in quip when the description is null or empty", () => {
    expect(formatReport(report(), null)).toBe(formatReport(report()));
    expect(formatReport(report(), "")).toBe(formatReport(report()));
    expect(formatReport(report(), undefined)).toBe(formatReport(report()));
  });
});

describe("HELP_TEXT", () => {
  it("exists and is non-empty", () => {
    expect(HELP_TEXT).toBeDefined();
    expect(HELP_TEXT.length).toBeGreaterThan(0);
  });

  it("lists the commands with the exact copy and alignment", () => {
    expect(HELP_TEXT).toBe(
      [
        "```",
        "/windwatcher              sniff the wind in this channel",
        "/windwatcher share        tell everybody how dead it is, nya",
        "/windwatcher daily        see if my daily report is on",
        "/windwatcher on           pick a time for a daily report",
        "/windwatcher on 09:00     skip the picker, just set it",
        "/windwatcher off          let me nap (no more daily reports)",
        "/windwatcher help         you are here :3",
        "```",
      ].join("\n"),
    );
  });
});

describe("verdict quips", () => {
  const QUIPS: Record<Report["verdict"], string[]> = {
    gale: [
      "nyaaa it's so loud in here, my ears are flapping!!",
      "hold onto your whiskers, it's a full gale :3",
      "so many messages,,, i'm being blown off the windowsill",
      "zoomies weather!! everybody's awake ^w^",
    ],
    breezy: [
      "mrrp, a nice breeze. perfect for a windowsill nap :3",
      "my whiskers are wiggling. someone's home!",
      "soft wind, soft paws, good channel ^w^",
      "a cozy little breeze. i approve, nya",
    ],
    "barely a breeze": [
      "mrrp? i felt something. might've been my own tail,,,",
      "one leaf moved. i chased it. now it's quiet again",
      "it's so sleepy in here,,, _yawns_",
      "a teeny tiny draft. i'm keeping my blanket",
    ],
    "dead calm": [
      "mrrp,,, i poked the channel and it didn't move.",
      "hello? nya? ,,,only my echo came back",
      "so quiet i can hear my own whiskers",
      "a tumbleweed rolled by. i sat on it. it's mine now",
    ],
  };
  const VERDICTS = Object.keys(QUIPS) as Report["verdict"][];

  function reportFor(verdict: Report["verdict"], nowMs: number): Report {
    return report({
      nowMs,
      lastMessageMs: nowMs - 6 * DAY_MS,
      longestSilenceMs: 9 * DAY_MS,
      score: 50,
      verdict,
    });
  }

  function quipOf(r: Report): string {
    return formatReport(r).split("\n")[2];
  }

  it("each verdict gives a quip from its own list", () => {
    const nowMs = 1_700_000_000_000;
    for (const verdict of VERDICTS) {
      const quip = quipOf(reportFor(verdict, nowMs));
      expect(QUIPS[verdict]).toContain(quip);
    }
  });

  it("the quip is stable within the same UTC day", () => {
    const dayStart = 19675 * DAY_MS;
    const morning = dayStart + 60_000;
    const night = dayStart + DAY_MS - 60_000;
    for (const verdict of VERDICTS) {
      expect(quipOf(reportFor(verdict, morning))).toBe(
        quipOf(reportFor(verdict, night)),
      );
    }
  });

  it("the quip changes the next UTC day", () => {
    const dayStart = 19675 * DAY_MS;
    for (const verdict of VERDICTS) {
      const today = quipOf(reportFor(verdict, dayStart));
      const tomorrow = quipOf(reportFor(verdict, dayStart + DAY_MS));
      expect(tomorrow).not.toBe(today);
    }
  });

  it("picks the quip from the UTC day number modulo 4", () => {
    for (const verdict of VERDICTS) {
      for (let day = 0; day < 8; day++) {
        const nowMs = day * DAY_MS + 12 * 60 * 60 * 1000;
        expect(quipOf(reportFor(verdict, nowMs))).toBe(QUIPS[verdict][day % 4]);
      }
    }
  });
});
