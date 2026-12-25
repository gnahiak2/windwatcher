import { parseCommand } from "./command.js";
import { describeSafely, type Describer } from "./describer.js";
import { formatReport, HELP_TEXT } from "./format.js";
import { buildReport } from "./measure.js";
import { localDateTime, newSetting } from "./schedule.js";
import type { DailyStore } from "./store.js";
import type { ChannelSnapshot, Report } from "./types.js";

export interface HandlerDeps {
  readChannel(channelId: string): Promise<ChannelSnapshot>;
  getTimeZone(userId: string): Promise<string>;
  postMessage(channelId: string, text: string): Promise<void>;
  isNotInChannel(error: unknown): boolean;
  store: Pick<DailyStore, "get" | "set" | "remove">;
  now(): number;
  logError(channelId: string, error: unknown): void;
  describeReport?: Describer;
}

export interface CommandInput {
  text: string;
  channelId: string;
  userId: string;
  /** Sends a private reply. */
  reply(text: string): Promise<void>;
  /** Sends a private time picker. */
  replyPicker(initialTime: string): Promise<void>;
}

export async function renderReport(
  report: Report,
  describeReport: Describer | undefined,
  logError: (error: unknown) => void,
): Promise<string> {
  const description = await describeSafely(describeReport, report, logError);
  return formatReport(report, description);
}

const NOT_IN_CHANNEL_REPLY =
  "my wind sensors can't reach this channel yet. run /invite @windwatcher and try again.";
const GENERIC_ERROR_REPLY = "the wind knocked my notes away. try again in a minute.";
const READING_CHANNEL_PROGRESS_REPLY =
  "sniffing the wind... busy channels can take a few minutes.";
const CHECKING_CHANNEL_PROGRESS_REPLY =
  "checking i can feel the wind here... busy channels can take a few minutes.";

export function createHandler(deps: HandlerDeps): (input: CommandInput) => Promise<void> {
  return async function handle(input: CommandInput): Promise<void> {
    const safeReply = async (text: string): Promise<boolean> => {
      try {
        await input.reply(text);
        return true;
      } catch (err) {
        deps.logError(input.channelId, err);
        return false;
      }
    };

    const replyError = async (err: unknown): Promise<void> => {
      if (deps.isNotInChannel(err)) {
        await safeReply(NOT_IN_CHANNEL_REPLY);
        return;
      }
      deps.logError(input.channelId, err);
      await safeReply(GENERIC_ERROR_REPLY);
    };

    const resolveTimeZone = async (): Promise<string> => {
      try {
        return await deps.getTimeZone(input.userId);
      } catch (err) {
        deps.logError(input.channelId, err);
        return "UTC";
      }
    };

    try {
      const command = parseCommand(input.text);

      switch (command.kind) {
        case "check": {
          await safeReply(READING_CHANNEL_PROGRESS_REPLY);
          const snapshot = await deps.readChannel(input.channelId);
          const timeZone = await resolveTimeZone();
          const report = buildReport(snapshot, timeZone);
          const text = await renderReport(report, deps.describeReport, (err) =>
            deps.logError(input.channelId, err),
          );
          await safeReply(text);
          return;
        }

        case "share": {
          await safeReply(READING_CHANNEL_PROGRESS_REPLY);
          const snapshot = await deps.readChannel(input.channelId);
          const timeZone = await resolveTimeZone();
          const report = buildReport(snapshot, timeZone);
          const text = await renderReport(report, deps.describeReport, (err) =>
            deps.logError(input.channelId, err),
          );
          try {
            await deps.postMessage(input.channelId, text);
          } catch (err) {
            await replyError(err);
          }
          return;
        }

        case "help": {
          await safeReply(HELP_TEXT);
          return;
        }

        case "daily-show": {
          const setting = deps.store.get(input.channelId);
          if (setting) {
            await safeReply(
              `daily report is on: ${setting.time} (${setting.timeZone}). i'm watching the clouds.`,
            );
          } else {
            await safeReply(
              "daily report is off. quiet skies for now. run /windwatcher on to turn it on.",
            );
          }
          return;
        }

        case "daily-off": {
          await deps.store.remove(input.channelId);
          await safeReply("daily report is off. the wind is resting.");
          return;
        }

        case "daily-pick": {
          const setting = deps.store.get(input.channelId);
          await input.replyPicker(setting?.time ?? "09:00");
          return;
        }

        case "daily-set": {
          await safeReply(CHECKING_CHANNEL_PROGRESS_REPLY);
          // Prove the channel can be read first.
          await deps.readChannel(input.channelId);
          // Then get the caller's timezone.
          const timeZone = await deps.getTimeZone(input.userId);
          // Build the setting using the stored setting as it is at that moment.
          const existing = deps.store.get(input.channelId);
          const nowMs = deps.now();
          const setting = newSetting(
            input.channelId,
            command.time,
            timeZone,
            nowMs,
            existing,
          );
          // Save it.
          await deps.store.set(setting);
          // Reply only after save succeeds.
          const today = localDateTime(nowMs, timeZone).date;
          const starts = setting.lastPostedDate === today ? "tomorrow" : "today";
          await safeReply(
            `daily report set for ${setting.time} (${setting.timeZone}), starting ${starts}. i'll go warm up my weather vane.`,
          );
          return;
        }

        default: {
          // Exhaustiveness guard; treat as help.
          const _exhaustive: never = command;
          void _exhaustive;
          await safeReply(HELP_TEXT);
          return;
        }
      }
    } catch (err) {
      await replyError(err);
    }
  };
}
