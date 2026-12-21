import type { Report } from './types.js';

/**
 * Formats a Report into the spec's text layout.
 * First two lines plain, figures in a code block.
 * Emoji: 💨 gale, 🌬️ breezy, 🍃 barely a breeze, 🪦 dead calm
 */
export function formatReport(r: Report): string {
  const emoji = verdictEmoji(r.verdict);
  const roundedDays = Math.round(r.stats.windowDays);
  const windowLabel = roundedDays === 1 ? 'last 1 day' : `last ${roundedDays} days`;
  
  const lines: string[] = [];
  
  // Headline
  const channelName = r.channelName.startsWith('#') ? r.channelName : `#${r.channelName}`;
  lines.push(`${emoji} ${channelName}: ${r.verdict}`);
  lines.push(`deadness ${r.score}/100 · ${windowLabel}`);
  lines.push('');
  
  // Code block
  lines.push('```');
  
  // Last human message
  const lastMessageLine = formatLastMessage(r.stats.lastMessageMs, r.nowMs, r.stats.previousMessages);
  lines.push(`last human message   ${lastMessageLine}`);
  
  // Messages
  const messagesLine = formatMessages(r.stats.messages, r.stats.previousMessages);
  lines.push(`messages             ${messagesLine}`);
  
  // People talking
  lines.push(`people talking       ${r.stats.talkers} of ${r.stats.members} members`);
  
  // Messages with reply
  const replyRateLine = r.stats.replyRate === null ? 'n/a' : `${Math.round(r.stats.replyRate * 100)}%`;
  lines.push(`messages with reply  ${replyRateLine}`);
  
  // Longest silence
  const silenceLine = formatSilence(r.stats.longestSilenceMs);
  lines.push(`longest silence      ${silenceLine}`);
  
  lines.push('```');
  
  return lines.join('\n');
}

function verdictEmoji(verdict: string): string {
  switch (verdict) {
    case 'gale':
      return '💨';
    case 'breezy':
      return '🌬️';
    case 'barely a breeze':
      return '🍃';
    case 'dead calm':
      return '🪦';
    default:
      return '🍃';
  }
}

function formatLastMessage(lastMessageMs: number | null, nowMs: number, previousMessages: number | null): string {
  if (lastMessageMs === null) {
    // No messages at all
    if (previousMessages === null) {
      return 'none yet';
    }
    return 'none in the last 60 days';
  }
  
  const duration = formatDuration(nowMs - lastMessageMs);
  // "just now" stands alone without "ago"
  if (duration === 'just now') {
    return 'just now';
  }
  return `${duration} ago`;
}

function formatMessages(messages: number, previousMessages: number | null): string {
  if (previousMessages === null) {
    return String(messages);
  }
  return `${messages} (was ${previousMessages} the month before)`;
}

function formatSilence(ms: number): string {
  const minuteMs = 60 * 1000;
  if (ms < minuteMs) {
    return 'under a minute';
  }
  return formatDuration(ms);
}

/**
 * Formats a duration in milliseconds to the largest whole unit.
 * Under a minute: "just now"
 * 1 minute: "1 minute"
 * 59 minutes: "59 minutes"
 * 1 hour: "1 hour"
 * 25 hours: "1 day"
 * 2 days: "2 days"
 */
export function formatDuration(ms: number): string {
  const minuteMs = 60 * 1000;
  const hourMs = 60 * minuteMs;
  const dayMs = 24 * hourMs;
  
  if (ms < minuteMs) {
    return 'just now';
  }
  
  if (ms < hourMs) {
    const minutes = Math.floor(ms / minuteMs);
    return minutes === 1 ? '1 minute' : `${minutes} minutes`;
  }
  
  if (ms < dayMs) {
    const hours = Math.floor(ms / hourMs);
    return hours === 1 ? '1 hour' : `${hours} hours`;
  }
  
  const days = Math.floor(ms / dayMs);
  return days === 1 ? '1 day' : `${days} days`;
}

export const HELP_TEXT = [
  '```',
  '/windwatcher              report on this channel',
  '/windwatcher share        post the report in the channel',
  '/windwatcher daily        show the daily setting',
  '/windwatcher on           pick a time for the daily report',
  '/windwatcher on 09:00     set it directly',
  '/windwatcher off          stop daily reports',
  '/windwatcher help         show this help',
  '```',
].join('\n');
