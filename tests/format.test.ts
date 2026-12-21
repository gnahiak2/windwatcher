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
