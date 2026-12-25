import { describe, it, expect } from 'bun:test';
import { formatReport, HELP_TEXT } from '../src/format.js';
import type { Report } from '../src/types.js';

describe('formatReport', () => {
  // Spec's exact example: score 78, barely a breeze
  it('formats the spec example exactly', () => {
    const report: Report = {
      channelName: 'random',
      nowMs: 1_700_000_000_000,
      stats: {
        windowDays: 30,
        lastMessageMs: 1_699_481_600_000, // 6 days ago
        messages: 14,
        previousMessages: 61,
        talkers: 3,
        members: 48,
        replyRate: 0.21,
        longestSilenceMs: 9 * 24 * 60 * 60 * 1000, // 9 days
      },
      score: 78,
      verdict: 'barely a breeze',
    };

    const expected = [
      '🍃 #random: barely a breeze',
      'deadness 78/100 · last 30 days',
      'almost still. one leaf moved, maybe.',
      '',
      '```',
      'last human message   6 days ago',
      'messages             14 (was 61 the month before)',
      'people talking       3 of 48 members',
      'messages with reply  21%',
      'longest silence      9 days',
      '```',
    ].join('\n');

    expect(formatReport(report)).toBe(expected);
  });

  // Verdict emoji
  it('gale uses 💨', () => {
    const report: Report = {
      channelName: 'general',
      nowMs: 1_700_000_000_000,
      stats: {
        windowDays: 30,
        lastMessageMs: 1_699_913_600_000,
        messages: 100,
        previousMessages: 100,
        talkers: 20,
        members: 50,
        replyRate: 0.6,
        longestSilenceMs: 0,
      },
      score: 10,
      verdict: 'gale',
    };
    expect(formatReport(report)).toContain('💨 #general: gale');
  });

  it('breezy uses 🌬️', () => {
    const report: Report = {
      channelName: 'general',
      nowMs: 1_700_000_000_000,
      stats: {
        windowDays: 30,
        lastMessageMs: 1_699_913_600_000,
        messages: 100,
        previousMessages: 100,
        talkers: 20,
        members: 50,
        replyRate: 0.6,
        longestSilenceMs: 0,
      },
      score: 30,
      verdict: 'breezy',
    };
    expect(formatReport(report)).toContain('🌬️ #general: breezy');
  });

  it('dead calm uses 🪦', () => {
    const report: Report = {
      channelName: 'archived',
      nowMs: 1_700_000_000_000,
      stats: {
        windowDays: 30,
        lastMessageMs: null,
        messages: 0,
        previousMessages: 0,
        talkers: 0,
        members: 5,
        replyRate: null,
        longestSilenceMs: 30 * 24 * 60 * 60 * 1000,
      },
      score: 100,
      verdict: 'dead calm',
    };
    expect(formatReport(report)).toContain('🪦 #archived: dead calm');
  });

  // Singular "last 1 day"
  it('windowDays singular when 1', () => {
    const report: Report = {
      channelName: 'new',
      nowMs: 1_700_000_000_000,
      stats: {
        windowDays: 1,
        lastMessageMs: 1_699_913_600_000,
        messages: 5,
        previousMessages: null,
        talkers: 2,
        members: 10,
        replyRate: 0.5,
        longestSilenceMs: 12 * 60 * 60 * 1000,
      },
      score: 40,
      verdict: 'breezy',
    };
    expect(formatReport(report)).toContain('last 1 day');
  });

  // Durations: days, hours, minutes
  it('duration in hours', () => {
    const report: Report = {
      channelName: 'test',
      nowMs: 1_700_000_000_000,
      stats: {
        windowDays: 30,
        lastMessageMs: 1_699_996_400_000, // 1 hour ago
        messages: 10,
        previousMessages: 10,
        talkers: 5,
        members: 10,
        replyRate: 0.5,
        longestSilenceMs: 60 * 60 * 1000, // 1 hour
      },
      score: 20,
      verdict: 'gale',
    };
    expect(formatReport(report)).toContain('1 hour ago');
  });

  it('duration in minutes', () => {
    const report: Report = {
      channelName: 'test',
      nowMs: 1_700_000_000_000,
      stats: {
        windowDays: 30,
        lastMessageMs: 1_699_998_200_000, // 30 minutes ago (30 * 60 * 1000 = 1_800_000)
        messages: 10,
        previousMessages: 10,
        talkers: 5,
        members: 10,
        replyRate: 0.5,
        longestSilenceMs: 30 * 60 * 1000,
      },
      score: 20,
      verdict: 'gale',
    };
    expect(formatReport(report)).toContain('30 minutes ago');
  });

  it('just now for under a minute', () => {
    const report: Report = {
      channelName: 'test',
      nowMs: 1_700_000_000_000,
      stats: {
        windowDays: 30,
        lastMessageMs: 1_699_999_970_000, // 30 seconds ago
        messages: 10,
        previousMessages: 10,
        talkers: 5,
        members: 10,
        replyRate: 0.5,
        longestSilenceMs: 30 * 1000,
      },
      score: 20,
      verdict: 'gale',
    };
    expect(formatReport(report)).toContain('just now');
  });

  // No messages at all
  it('no message in last 60 days', () => {
    const report: Report = {
      channelName: 'silent',
      nowMs: 1_700_000_000_000,
      stats: {
        windowDays: 30,
        lastMessageMs: null,
        messages: 0,
        previousMessages: 50,
        talkers: 0,
        members: 10,
        replyRate: null,
        longestSilenceMs: 30 * 24 * 60 * 60 * 1000,
      },
      score: 100,
      verdict: 'dead calm',
    };
    expect(formatReport(report)).toContain('none in the last 60 days');
  });

  it('none yet when channel under 60 days', () => {
    const report: Report = {
      channelName: 'brandnew',
      nowMs: 1_700_000_000_000,
      stats: {
        windowDays: 10,
        lastMessageMs: null,
        messages: 0,
        previousMessages: null,
        talkers: 0,
        members: 5,
        replyRate: null,
        longestSilenceMs: 10 * 24 * 60 * 60 * 1000,
      },
      score: 100,
      verdict: 'dead calm',
    };
    expect(formatReport(report)).toContain('none yet');
  });

  // Omit (was ...) when previousMessages is null
  it('omits previous messages when null', () => {
    const report: Report = {
      channelName: 'new',
      nowMs: 1_700_000_000_000,
      stats: {
        windowDays: 15,
        lastMessageMs: 1_699_900_000_000,
        messages: 5,
        previousMessages: null,
        talkers: 2,
        members: 10,
        replyRate: 0.4,
        longestSilenceMs: 24 * 60 * 60 * 1000,
      },
      score: 50,
      verdict: 'barely a breeze',
    };
    const formatted = formatReport(report);
    expect(formatted).not.toContain('(was');
    expect(formatted).toContain('messages             5');
  });

  // Null reply rate shows n/a
  it('null reply rate shows n/a', () => {
    const report: Report = {
      channelName: 'silent',
      nowMs: 1_700_000_000_000,
      stats: {
        windowDays: 30,
        lastMessageMs: null,
        messages: 0,
        previousMessages: 10,
        talkers: 0,
        members: 5,
        replyRate: null,
        longestSilenceMs: 30 * 24 * 60 * 60 * 1000,
      },
      score: 100,
      verdict: 'dead calm',
    };
    expect(formatReport(report)).toContain('n/a');
  });

  // Singular/plural for durations
  it('singular 1 day', () => {
    const report: Report = {
      channelName: 'test',
      nowMs: 1_700_000_000_000,
      stats: {
        windowDays: 30,
        lastMessageMs: 1_699_913_600_000, // 1 day ago
        messages: 10,
        previousMessages: 10,
        talkers: 5,
        members: 10,
        replyRate: 0.5,
        longestSilenceMs: 24 * 60 * 60 * 1000,
      },
      score: 20,
      verdict: 'gale',
    };
    expect(formatReport(report)).toContain('1 day ago');
  });

  it('singular 1 hour', () => {
    const report: Report = {
      channelName: 'test',
      nowMs: 1_700_000_000_000,
      stats: {
        windowDays: 30,
        lastMessageMs: 1_699_996_400_000,
        messages: 10,
        previousMessages: 10,
        talkers: 5,
        members: 10,
        replyRate: 0.5,
        longestSilenceMs: 60 * 60 * 1000,
      },
      score: 20,
      verdict: 'gale',
    };
    expect(formatReport(report)).toContain('1 hour');
  });

  it('singular 1 minute', () => {
    const report: Report = {
      channelName: 'test',
      nowMs: 1_700_000_000_000,
      stats: {
        windowDays: 30,
        lastMessageMs: 1_699_999_940_000,
        messages: 10,
        previousMessages: 10,
        talkers: 5,
        members: 10,
        replyRate: 0.5,
        longestSilenceMs: 60 * 1000,
      },
      score: 20,
      verdict: 'gale',
    };
    expect(formatReport(report)).toContain('1 minute');
  });
});

describe('HELP_TEXT', () => {
  it('exists and is non-empty', () => {
    expect(HELP_TEXT).toBeDefined();
    expect(HELP_TEXT.length).toBeGreaterThan(0);
  });

  it('lists the commands with the exact copy and alignment', () => {
    expect(HELP_TEXT).toBe(
      [
        '```',
        '/windwatcher              sniff the wind in this channel',
        '/windwatcher share        tell the whole channel how dead it is',
        '/windwatcher daily        see if the daily report is on',
        '/windwatcher on           pick a time for a daily report',
        '/windwatcher on 09:00     skip the picker, just set it',
        '/windwatcher off          let the wind rest (no more daily reports)',
        '/windwatcher help         you are here',
        '```',
      ].join('\n'),
    );
  });
});

describe('verdict quips', () => {
  const DAY_MS = 86_400_000;
  const QUIPS: Record<Report['verdict'], string[]> = {
    gale: [
      "hold onto your hats, it's loud in here.",
      "a full gale. the forecast is all wind.",
      "batten down the hatches, this channel is blowing.",
      "gusty and nonstop. bring a windbreaker.",
    ],
    breezy: [
      "a nice steady wind. someone's home.",
      "a gentle breeze. not a hurricane, not a whisper.",
      "breezy today. the air is moving.",
      "a pleasant breeze. windows open.",
    ],
    'barely a breeze': [
      "i felt something. might've been the fridge.",
      "a tiny draft. barely worth a jacket.",
      "the wind is shy today.",
      "almost still. one leaf moved, maybe.",
    ],
    'dead calm': [
      "a tumbleweed rolled by. it didn't stay.",
      "dead calm. the air is holding its breath.",
      "not a whisper of wind out there.",
      "the wind is on vacation.",
    ],
  };
  const VERDICTS = Object.keys(QUIPS) as Report['verdict'][];

  function reportFor(verdict: Report['verdict'], nowMs: number): Report {
    return {
      channelName: 'random',
      nowMs,
      stats: {
        windowDays: 30,
        lastMessageMs: nowMs - 6 * DAY_MS,
        messages: 14,
        previousMessages: 61,
        talkers: 3,
        members: 48,
        replyRate: 0.21,
        longestSilenceMs: 9 * DAY_MS,
      },
      score: 50,
      verdict,
    };
  }

  function quipOf(report: Report): string {
    return formatReport(report).split('\n')[2];
  }

  it('each verdict gives a quip from its own list', () => {
    const nowMs = 1_700_000_000_000;
    for (const verdict of VERDICTS) {
      const quip = quipOf(reportFor(verdict, nowMs));
      expect(QUIPS[verdict]).toContain(quip);
    }
  });

  it('the quip is stable within the same UTC day', () => {
    const dayStart = 19675 * DAY_MS;
    const morning = dayStart + 60_000;
    const night = dayStart + DAY_MS - 60_000;
    for (const verdict of VERDICTS) {
      expect(quipOf(reportFor(verdict, morning))).toBe(
        quipOf(reportFor(verdict, night)),
      );
    }
  });

  it('the quip changes the next UTC day', () => {
    const dayStart = 19675 * DAY_MS;
    for (const verdict of VERDICTS) {
      const today = quipOf(reportFor(verdict, dayStart));
      const tomorrow = quipOf(reportFor(verdict, dayStart + DAY_MS));
      expect(tomorrow).not.toBe(today);
    }
  });

  it('picks the quip from the UTC day number modulo 4', () => {
    for (const verdict of VERDICTS) {
      for (let day = 0; day < 8; day++) {
        const nowMs = day * DAY_MS + 12 * 60 * 60 * 1000;
        expect(quipOf(reportFor(verdict, nowMs))).toBe(QUIPS[verdict][day % 4]);
      }
    }
  });
});

describe('fix 1: fractional windowDays rounding', () => {
  it('rounds 11.734 to "last 12 days"', () => {
    const report: Report = {
      channelName: 'random',
      nowMs: 1_700_000_000_000,
      stats: {
        windowDays: 11.734,
        lastMessageMs: 1_699_913_600_000,
        messages: 10,
        previousMessages: 10,
        talkers: 5,
        members: 10,
        replyRate: 0.5,
        longestSilenceMs: 60 * 60 * 1000,
      },
      score: 20,
      verdict: 'gale',
    };
    expect(formatReport(report)).toContain('last 12 days');
  });

  it('rounds 1.3 to "last 1 day"', () => {
    const report: Report = {
      channelName: 'random',
      nowMs: 1_700_000_000_000,
      stats: {
        windowDays: 1.3,
        lastMessageMs: 1_699_913_600_000,
        messages: 10,
        previousMessages: 10,
        talkers: 5,
        members: 10,
        replyRate: 0.5,
        longestSilenceMs: 60 * 60 * 1000,
      },
      score: 20,
      verdict: 'gale',
    };
    expect(formatReport(report)).toContain('last 1 day');
  });

  it('rounds 1 to "last 1 day"', () => {
    const report: Report = {
      channelName: 'random',
      nowMs: 1_700_000_000_000,
      stats: {
        windowDays: 1,
        lastMessageMs: 1_699_913_600_000,
        messages: 10,
        previousMessages: 10,
        talkers: 5,
        members: 10,
        replyRate: 0.5,
        longestSilenceMs: 60 * 60 * 1000,
      },
      score: 20,
      verdict: 'gale',
    };
    expect(formatReport(report)).toContain('last 1 day');
  });
});

describe('fix 2: last message just now exact line', () => {
  it('shows "last human message   just now" when under a minute', () => {
    const report: Report = {
      channelName: 'random',
      nowMs: 1_700_000_000_000,
      stats: {
        windowDays: 30,
        lastMessageMs: 1_699_999_970_000, // 30 seconds ago
        messages: 10,
        previousMessages: 10,
        talkers: 5,
        members: 10,
        replyRate: 0.5,
        longestSilenceMs: 60 * 60 * 1000,
      },
      score: 20,
      verdict: 'gale',
    };
    const formatted = formatReport(report);
    expect(formatted).toContain('last human message   just now');
    expect(formatted).not.toContain('just now ago');
  });
});

describe('fix 3: longest silence under a minute exact line', () => {
  it('shows "longest silence      under a minute" when under a minute', () => {
    const report: Report = {
      channelName: 'random',
      nowMs: 1_700_000_000_000,
      stats: {
        windowDays: 30,
        lastMessageMs: 1_699_913_600_000,
        messages: 10,
        previousMessages: 10,
        talkers: 5,
        members: 10,
        replyRate: 0.5,
        longestSilenceMs: 30 * 1000, // 30 seconds
      },
      score: 20,
      verdict: 'gale',
    };
    const formatted = formatReport(report);
    expect(formatted).toContain('longest silence      under a minute');
    expect(formatted).not.toContain('longest silence      just now');
  });
});

describe('fix 4: channelName bare name adds #', () => {
  it('adds # to bare channel name "random"', () => {
    const report: Report = {
      channelName: 'random',
      nowMs: 1_700_000_000_000,
      stats: {
        windowDays: 30,
        lastMessageMs: 1_699_481_600_000,
        messages: 14,
        previousMessages: 61,
        talkers: 3,
        members: 48,
        replyRate: 0.21,
        longestSilenceMs: 9 * 24 * 60 * 60 * 1000,
      },
      score: 78,
      verdict: 'barely a breeze',
    };
    const formatted = formatReport(report);
    expect(formatted).toContain('🍃 #random: barely a breeze');
  });

  it('adds # to bare channel name "general"', () => {
    const report: Report = {
      channelName: 'general',
      nowMs: 1_700_000_000_000,
      stats: {
        windowDays: 30,
        lastMessageMs: 1_699_913_600_000,
        messages: 100,
        previousMessages: 100,
        talkers: 20,
        members: 50,
        replyRate: 0.6,
        longestSilenceMs: 0,
      },
      score: 10,
      verdict: 'gale',
    };
    const formatted = formatReport(report);
    expect(formatted).toContain('💨 #general: gale');
  });
});
