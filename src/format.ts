import { DAY_MS, type Report, type Verdict } from './types.js';

const QUIPS: Record<Verdict, readonly [string, string, string, string]> = {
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

function quipFor(verdict: Verdict, nowMs: number): string {
  const day = Math.floor(nowMs / DAY_MS);
  const quips = QUIPS[verdict] ?? QUIPS['barely a breeze'];
  return quips[day % 4];
}

/**
 * Formats a Report into the spec's text layout.
 * First two lines plain, figures in a code block.
 * Emoji: 💨 gale, 🌬️ breezy, 🍃 barely a breeze, 🪦 dead calm
 */
export function formatReport(r: Report, description?: string | null): string {
  const emoji = verdictEmoji(r.verdict);
  const roundedDays = Math.round(r.stats.windowDays);
  const windowLabel = roundedDays === 1 ? 'last 1 day' : `last ${roundedDays} days`;
  
  const lines: string[] = [];
  
  // Headline
  const channelName = r.channelName.startsWith('#') ? r.channelName : `#${r.channelName}`;
  lines.push(`${emoji} ${channelName}: ${r.verdict}`);
  lines.push(`deadness ${r.score}/100 · ${windowLabel}`);
  const quip =
    description !== undefined && description !== null && description.length > 0
      ? description
      : quipFor(r.verdict, r.nowMs);
  lines.push(quip);
  lines.push('');
  
  // Code block
  lines.push('```');
  
  // Last message
  const lastMessageLine = formatLastMessage(
    r.stats.lastMessageMs,
    r.nowMs,
    r.stats.previousMessages,
    r.timeZone,
  );
  lines.push(`last message         ${lastMessageLine}`);
  
  const busiestLine = formatBusiestTime(r.stats.busiestStartHour, r.timeZone);
  lines.push(`busiest time         ${busiestLine}`);
  
  // Messages
  const messagesLine = formatMessages(r.stats.messages, r.stats.previousMessages);
  lines.push(`messages             ${messagesLine}`);
  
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

function formatLastMessage(
  lastMessageMs: number | null,
  nowMs: number,
  previousMessages: number | null,
  timeZone: string,
): string {
  if (lastMessageMs === null) {
    // No messages at all
    if (previousMessages === null) {
      return 'none yet';
    }
    return 'none in the last 60 days';
  }
  
  const duration = formatDuration(nowMs - lastMessageMs);
  // "just now" stands alone without "ago"
  const base = duration === 'just now' ? 'just now' : `${duration} ago`;
  return `${base} (${formatLocalStamp(lastMessageMs, timeZone)})`;
}

function formatLocalStamp(ms: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms));

  const get = (type: Intl.DateTimeFormatPartTypes): string => {
    const part = parts.find((p) => p.type === type);
    return part ? part.value : '';
  };

  const month = get('month').toLowerCase();
  const day = get('day');
  let hour = get('hour');
  const minute = get('minute');
  if (hour === '24') hour = '00';

  return `${month} ${day}, ${hour}:${minute}`;
}

function formatBusiestTime(startHour: number | null, timeZone: string): string {
  if (startHour === null) {
    return 'not enough messages yet';
  }
  const endHour = (startHour + 3) % 24;
  const start = `${String(startHour).padStart(2, '0')}:00`;
  const end = `${String(endHour).padStart(2, '0')}:00`;
  return `${start}-${end} (${timeZone})`;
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
  '/windwatcher              sniff the wind in this channel',
  '/windwatcher share        tell the whole channel how dead it is',
  '/windwatcher daily        see if the daily report is on',
  '/windwatcher on           pick a time for a daily report',
  '/windwatcher on 09:00     skip the picker, just set it',
  '/windwatcher off          let the wind rest (no more daily reports)',
  '/windwatcher help         you are here',
  '```',
].join('\n');
