export const DAY_MS = 86_400_000;
export const WINDOW_DAYS = 30;

export interface ChannelMessage {
  tsMs: number;
  userId: string;
  isReply: boolean;
  /** Top-level messages only: a human other than the author replied. */
  hasOtherHumanReply: boolean;
}

/** Human messages from the last 60 days, in any order. */
export interface ChannelSnapshot {
  channelName: string;
  createdMs: number;
  nowMs: number;
  humanMemberIds: string[];
  messages: ChannelMessage[];
}

export interface ChannelStats {
  /** Length of the current window in days, from 1 to 30. May be fractional. */
  windowDays: number;
  /** Latest message in the snapshot, even if older than the window. */
  lastMessageMs: number | null;
  messages: number;
  /** Null when the channel is under 60 days old. */
  previousMessages: number | null;
  talkers: number;
  members: number;
  /** From 0 to 1. Null when the window has no top-level messages. */
  replyRate: number | null;
  longestSilenceMs: number;
}

export type Verdict = "gale" | "breezy" | "barely a breeze" | "dead calm";

export interface Report {
  channelName: string;
  nowMs: number;
  stats: ChannelStats;
  score: number;
  verdict: Verdict;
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
