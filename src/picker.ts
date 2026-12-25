import type { KnownBlock } from "@slack/web-api";

export const PICKER_BLOCK_ID = "daily_picker";
export const PICKER_TIME_ACTION = "daily_time";
export const PICKER_ON_ACTION = "daily_on";

export function buildPicker(initialTime: string): { text: string; blocks: KnownBlock[] } {
  return {
    text: "pick a time below, nya. or run /windwatcher on 09:00",
    blocks: [
      {
        type: "section",
        text: {
          type: "plain_text",
          text: "when should i bring you the daily report? times are in your slack timezone :3",
        },
      },
      {
        type: "actions",
        block_id: PICKER_BLOCK_ID,
        elements: [
          {
            type: "timepicker",
            action_id: PICKER_TIME_ACTION,
            initial_time: initialTime,
          },
          {
            type: "button",
            action_id: PICKER_ON_ACTION,
            text: {
              type: "plain_text",
              text: "wake me up :3",
            },
            style: "primary",
          },
        ],
      },
    ],
  };
}

export function readPickedTime(state: unknown): string | null {
  try {
    if (typeof state !== "object" || state === null) return null;
    const values = (state as { values?: unknown }).values;
    if (typeof values !== "object" || values === null) return null;
    const block = (values as Record<string, unknown>)[PICKER_BLOCK_ID];
    if (typeof block !== "object" || block === null) return null;
    const action = (block as Record<string, unknown>)[PICKER_TIME_ACTION];
    if (typeof action !== "object" || action === null) return null;
    const selected = (action as { selected_time?: unknown }).selected_time;
    if (typeof selected !== "string") return null;
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(selected)) return null;
    return selected;
  } catch {
    return null;
  }
}
