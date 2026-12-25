import { DAY_MS, type Report, type Verdict } from './types.js';

const QUIPS: Record<Verdict, readonly [string, string, string, string]> = {
  gale: [
    "omg it's so loud in here, i love it",
    "everybody's talking at once,,, hold onto your hats :3",
    "so many messages!! i can barely keep up",
    "this channel had like three coffees today",
  ],
  breezy: [
    "ooh nice, it's comfy in here :3",
    "a cozy lil breeze. good vibes only",
    "someone's home!! hi!!",
    "not too loud, not too quiet. just right",
  ],
  'barely a breeze': [
    "it's kinda sleepy in here,,,",
    "i heard something! oh wait, that was the fridge",
    "one (1) leaf moved. very exciting",
    "psst,,, somebody say hi?",
  ],
  'dead calm': [
    "um,,, hello? anybody? :c",
    "it's so quiet i can hear myself blink",
    "a tumbleweed rolled by. we're friends now",
    "this channel fell asleep and forgot its alarm",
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
  lines.push(`${emoji} ${channelName}: ${r.verdict} ${verdictFace(r.verdict)}`);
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

function verdictFace(verdict: string): string {
  switch (verdict) {
    case 'gale':
      return '\\(^o^)/';
    case 'breezy':
      return '(^-^)';
    case 'barely a breeze':
      return '(-_-) zzz';
    case 'dead calm':
      return '(x_x)';
    default:
      return '(-_-) zzz';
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
  '/windwatcher              see how dead this channel is',
  '/windwatcher share        show everybody the report',
  '/windwatcher daily        check if daily reports are on',
  '/windwatcher on           pick a time for daily reports',
  '/windwatcher on 09:00     skip the picker, just set it',
  '/windwatcher off          no more daily reports, i\'ll nap',
  '/windwatcher help         you are here :3',
  '```',
].join('\n');
