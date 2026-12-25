import { describe, expect, it } from "bun:test";
import {
  buildPicker,
  PICKER_BLOCK_ID,
  PICKER_ON_ACTION,
  PICKER_TIME_ACTION,
  readPickedTime,
} from "../src/picker.js";

describe("buildPicker", () => {
  it("returns fallback text and the expected blocks", () => {
    const picker = buildPicker("09:00");

    expect(picker.text).toBe("pick a time below, nya. or run /windwatcher on 09:00");
    expect(picker.blocks).toHaveLength(2);

    const [section, actions] = picker.blocks as any[];
    expect(section.type).toBe("section");
    expect(section.text).toEqual({
      type: "plain_text",
      text: "when should i bring you the daily report? times are in your slack timezone :3",
    });

    expect(actions.type).toBe("actions");
    expect(actions.block_id).toBe(PICKER_BLOCK_ID);
    expect(actions.elements).toHaveLength(2);

    const [timepicker, button] = actions.elements;
    expect(timepicker).toEqual({
      type: "timepicker",
      action_id: PICKER_TIME_ACTION,
      initial_time: "09:00",
    });
    expect("timezone" in timepicker).toBe(false);

    expect(button).toEqual({
      type: "button",
      action_id: PICKER_ON_ACTION,
      text: { type: "plain_text", text: "wake me up :3" },
      style: "primary",
    });
  });

  it("uses the provided initial time", () => {
    const picker = buildPicker("17:30");
    const actions = picker.blocks[1] as any;
    expect(actions.elements[0].initial_time).toBe("17:30");
  });
});

describe("readPickedTime", () => {
  it("reads a valid selected time", () => {
    const state = {
      values: {
        [PICKER_BLOCK_ID]: {
          [PICKER_TIME_ACTION]: { selected_time: "09:45" },
        },
      },
    };
    expect(readPickedTime(state)).toBe("09:45");
  });

  it("accepts boundary times", () => {
    expect(
      readPickedTime({
        values: { [PICKER_BLOCK_ID]: { [PICKER_TIME_ACTION]: { selected_time: "00:00" } } },
      }),
    ).toBe("00:00");
    expect(
      readPickedTime({
        values: { [PICKER_BLOCK_ID]: { [PICKER_TIME_ACTION]: { selected_time: "23:59" } } },
      }),
    ).toBe("23:59");
  });

  it("returns null for null/undefined/missing state", () => {
    expect(readPickedTime(null)).toBeNull();
    expect(readPickedTime(undefined)).toBeNull();
    expect(readPickedTime({})).toBeNull();
    expect(readPickedTime({ values: {} })).toBeNull();
    expect(readPickedTime({ values: { [PICKER_BLOCK_ID]: {} } })).toBeNull();
  });

  it("returns null for malformed values", () => {
    expect(readPickedTime({ values: "nope" })).toBeNull();
    expect(readPickedTime({ values: { [PICKER_BLOCK_ID]: "nope" } })).toBeNull();
    expect(
      readPickedTime({
        values: { [PICKER_BLOCK_ID]: { [PICKER_TIME_ACTION]: { selected_time: 900 } } },
      }),
    ).toBeNull();
    expect(
      readPickedTime({
        values: { [PICKER_BLOCK_ID]: { [PICKER_TIME_ACTION]: null } },
      }),
    ).toBeNull();
  });

  it("returns null for invalid or out-of-range times", () => {
    const bad = [
      "9:00",
      "09:0",
      "24:00",
      "23:60",
      "99:99",
      "ab:cd",
      "09:00:00",
      "",
      " 09:00",
    ];
    for (const selected_time of bad) {
      expect(
        readPickedTime({
          values: { [PICKER_BLOCK_ID]: { [PICKER_TIME_ACTION]: { selected_time } } },
        }),
      ).toBeNull();
    }
  });

  it("never throws on weird input", () => {
    const weird: unknown[] = [0, "", true, [], Symbol("x"), () => 1, BigInt(1)];
    for (const value of weird) {
      expect(() => readPickedTime(value)).not.toThrow();
      expect(readPickedTime(value)).toBeNull();
    }
  });
});
