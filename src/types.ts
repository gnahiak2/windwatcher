export const DAY_MS = 86_400_000;
export const WINDOW_DAYS = 30;

/** Channel messages from the last 60 days as timestamps and thread reply counts, plus the latest activity time. */
export interface ChannelSnapshot {
  channelName: string;
  createdMs: number;
  nowMs: number;
  /** In-range channel message and latest_reply timestamps in milliseconds, in any order. */
  messageTimesMs: number[];
  /** Thread reply counts keyed by the thread parent's timestamp in milliseconds. */
  threadReplies: { atMs: number; count: number }[];
  /** Latest in-range timestamp, or null. */
  lastActivityMs: number | null;
}

export interface ChannelStats {
  /** Length of the current window in days, from 1 to 30. May be fractional. */
  windowDays: number;
  /** Latest activity in the snapshot, even if older than the window. */
  lastMessageMs: number | null;
  messages: number;
  /** Null when the channel is under 60 days old. */
  previousMessages: number | null;
  longestSilenceMs: number;
  busiestStartHour: number | null;
}

export type Verdict = "gale" | "breezy" | "barely a breeze" | "dead calm";

export interface Report {
  channelName: string;
  nowMs: number;
  stats: ChannelStats;
  score: number;
  verdict: Verdict;
  timeZone: string;
}

export type Command =
  | { kind: "check" }
  | { kind: "share" }
  | { kind: "daily-show" }
  | { kind: "daily-off" }
  | { kind: "daily-set"; time: string }
  | { kind: "daily-pick" }
  | { kind: "help" };

export interface DailySetting {
  channelId: string;
  /** 24-hour HH:MM */
  time: string;
  /** IANA name */
  timeZone: string;
  /** Local YYYY-MM-DD of the last post, or the date skipped at setup. */
  lastPostedDate: string | null;
}
