import { describe, expect, it, vi } from "bun:test";
import {
  DEFAULT_GEMINI_MODEL,
  DESCRIBER_MAX_OUTPUT_TOKENS,
  DESCRIBER_SYSTEM_PROMPT,
  buildDescriptionPrompt,
  cleanDescription,
  createDescriber,
  describeSafely,
  isValidModelName,
  type FetchLike,
} from "../src/describer.js";
import type { Report } from "../src/types.js";

const DAY_MS = 86_400_000;
const NOW_MS = 1_700_000_000_000;
const LAST_MS = NOW_MS - 6 * DAY_MS;
const KEY = "super-secret-gemini-key-123";
const SECRET_CHANNEL = "Project-Xylophone-Zebra";
const SECRET_TIMEZONE = "Pacific/Chatham";
const SECRET_BODY = "secret-response-body-xyz";

function sampleReport(): Report {
  return {
    channelName: SECRET_CHANNEL,
    nowMs: NOW_MS,
    stats: {
      windowDays: 30,
      lastMessageMs: LAST_MS,
      messages: 14,
      previousMessages: 61,
      longestSilenceMs: 9 * DAY_MS,
      busiestStartHour: 14,
    },
    score: 78,
    verdict: "barely a breeze",
    timeZone: SECRET_TIMEZONE,
  };
}

function responseWith(
  text: string | null,
  finishReason: string | null = "STOP",
): Response {
  const candidate: Record<string, unknown> = {
    content: { parts: text === null ? [] : [{ text }], role: "model" },
    index: 0,
  };
  if (finishReason !== null) {
    candidate.finishReason = finishReason;
  }
  return new Response(JSON.stringify({ candidates: [candidate] }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function makeFetch(respond: (url: string, init: RequestInit) => Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return respond(url, init);
  };
  return { fetch, calls };
}

function makeDescriber(
  fetch: FetchLike,
  logs: string[] = [],
  overrides: { apiKey?: string; model?: string; timeoutMs?: number } = {},
) {
  return createDescriber({
    apiKey: overrides.apiKey ?? KEY,
    model: overrides.model ?? DEFAULT_GEMINI_MODEL,
    fetch,
    timeoutMs: overrides.timeoutMs,
    logError: (reason) => logs.push(reason),
  });
}

const EXPECTED_USER_PROMPT = [
  "score: 78/100",
  "verdict: barely a breeze",
  "window days: 30",
  "messages: 14",
  "previous messages: 61",
  "time since last message: 6 days",
  "longest silence: 9 days",
  "busiest hours: 14:00-17:00",
].join("\n");

describe("createDescriber request", () => {
  it("sends the exact generateContent request body and header with the default model", async () => {
    const logs: string[] = [];
    const { fetch, calls } = makeFetch(async () =>
      responseWith("a dust devil is filing a missing wind report."),
    );
    const describe = makeDescriber(fetch, logs);

    const result = await describe(sampleReport());

    expect(result).toBe("a dust devil is filing a missing wind report.");
    expect(logs).toEqual([]);
    expect(calls).toHaveLength(1);

    const { url, init } = calls[0];
    expect(url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
    );
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      "Content-Type": "application/json",
      "x-goog-api-key": KEY,
    });
    expect(typeof init.body).toBe("string");

    const body = JSON.parse(init.body as string);
    expect(body).toEqual({
      systemInstruction: { parts: [{ text: DESCRIBER_SYSTEM_PROMPT }] },
      contents: [
        {
          role: "user",
          parts: [{ text: EXPECTED_USER_PROMPT }],
        },
      ],
      generationConfig: {
        thinkingConfig: { thinkingLevel: "minimal" },
        maxOutputTokens: DESCRIBER_MAX_OUTPUT_TOKENS,
      },
    });
    expect(DESCRIBER_MAX_OUTPUT_TOKENS).toBe(512);
    expect(buildDescriptionPrompt(sampleReport())).toBe(EXPECTED_USER_PROMPT);
  });

  it("sends only the allowed aggregate numbers and never private identifiers", async () => {
    const { fetch, calls } = makeFetch(async () => responseWith("dead calm."));
    const describe = makeDescriber(fetch);

    await describe(sampleReport());

    const { url, init } = calls[0];
    const bodyText = init.body as string;
    const body = JSON.parse(bodyText);
    const everything = `${url}\n${bodyText}\n${JSON.stringify(init.headers)}`;

    expect(body.contents[0].parts[0].text).toBe(EXPECTED_USER_PROMPT);
    expect(bodyText).not.toContain(SECRET_CHANNEL);
    expect(bodyText).not.toContain(SECRET_TIMEZONE);
    expect(bodyText).not.toContain(String(NOW_MS));
    expect(bodyText).not.toContain(String(LAST_MS));
    expect(bodyText).not.toContain("2023-11-14");
    expect(bodyText).not.toContain("channelName");
    expect(bodyText).not.toContain("timeZone");
    expect(bodyText).not.toContain("nowMs");
    expect(bodyText).not.toContain("lastMessageMs");
    expect(everything.match(new RegExp(KEY, "g"))).toHaveLength(1);
    expect(url).not.toContain(KEY);
    expect(bodyText).not.toContain(KEY);
  });

  it("uses unknown and rounded text for missing values", async () => {
    const report: Report = {
      channelName: SECRET_CHANNEL,
      nowMs: NOW_MS,
      stats: {
        windowDays: 12.4,
        lastMessageMs: null,
        messages: 0,
        previousMessages: null,
        longestSilenceMs: 12 * DAY_MS,
        busiestStartHour: null,
      },
      score: 100,
      verdict: "dead calm",
      timeZone: SECRET_TIMEZONE,
    };
    const { fetch, calls } = makeFetch(async () => responseWith("dead calm."));
    const describe = makeDescriber(fetch);

    await describe(report);

    const body = JSON.parse(calls[0].init.body as string);
    expect(body.contents[0].parts[0].text).toBe(
      [
        "score: 100/100",
        "verdict: dead calm",
        "window days: 12",
        "messages: 0",
        "previous messages: unknown",
        "time since last message: none",
        "longest silence: 12 days",
        "busiest hours: not enough messages",
      ].join("\n"),
    );
  });

  it("uses the model passed in the URL", async () => {
    const { fetch, calls } = makeFetch(async () => responseWith("wind."));
    const describe = makeDescriber(fetch, [], { model: "gemini-test-model" });

    await describe(sampleReport());

    expect(calls[0].url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-test-model:generateContent",
    );
  });

  it("concatenates text parts", async () => {
    const { fetch } = makeFetch(
      async () =>
        new Response(
          JSON.stringify({
            candidates: [
              {
                finishReason: "STOP",
                content: { parts: [{ text: "the " }, { text: "wind." }] },
              },
            ],
          }),
          { status: 200 },
        ),
    );
    const describe = makeDescriber(fetch);

    expect(await describe(sampleReport())).toBe("the wind.");
  });
});

describe("cleanDescription", () => {
  it("collapses whitespace, strips quotes and markdown, and lowercases", () => {
    expect(cleanDescription('  "The   WIND\tis   DEAD"  ')).toBe("the wind is dead");
    expect(cleanDescription(" 'the wind is dead' ")).toBe("the wind is dead");
    expect(cleanDescription("“the wind is dead”")).toBe("the wind is dead");
    expect(cleanDescription("\"'the wind is dead'\"")).toBe("the wind is dead");
    expect(cleanDescription("`*The* _wind_ ~is~ <DEAD> @here")).toBe(
      "the wind is dead here",
    );
    expect(cleanDescription("the wind\nis   dead")).toBe("the wind is dead");
    expect(cleanDescription('"the wind" is dead')).toBe('"the wind" is dead');
  });

  it("returns null for empty output", () => {
    expect(cleanDescription("")).toBeNull();
    expect(cleanDescription("   \n\t ")).toBeNull();
    expect(cleanDescription('""')).toBeNull();
    expect(cleanDescription("''")).toBeNull();
  });

  it("accepts 200 characters and rejects 201", () => {
    expect(cleanDescription("a".repeat(200))).toBe("a".repeat(200));
    expect(cleanDescription("a".repeat(201))).toBeNull();
  });

  it("keeps :3 and ,,,", () => {
    expect(cleanDescription("um,,, the wind is napping :3")).toBe(
      "um,,, the wind is napping :3",
    );
  });

  it("rejects urls", () => {
    expect(cleanDescription("see https://example.com for wind")).toBeNull();
    expect(cleanDescription("visit http://example.com")).toBeNull();
    expect(cleanDescription("visit www.example.com")).toBeNull();
    expect(cleanDescription("check example.com now")).toBeNull();
  });
});

describe("createDescriber rejections", () => {
  it("cleans the model text", async () => {
    const { fetch } = makeFetch(async () =>
      responseWith("  *THE   WIND* IS DEAD  "),
    );
    const describe = makeDescriber(fetch);

    expect(await describe(sampleReport())).toBe("the wind is dead");
  });

  it("returns null and logs for every non-STOP finish reason", async () => {
    for (const reason of ["MAX_TOKENS", "SAFETY", "RECITATION", "OTHER", "stop", null]) {
      const logs: string[] = [];
      const { fetch } = makeFetch(async () => responseWith("wind.", reason));
      const describe = makeDescriber(fetch, logs);

      expect(await describe(sampleReport())).toBeNull();
      expect(logs).toEqual(["unexpected finish reason"]);
    }
  });

  it("returns null for malformed responses", async () => {
    const bodies = [
      "not json",
      JSON.stringify({}),
      JSON.stringify({ candidates: [] }),
      JSON.stringify({ candidates: [{}] }),
      JSON.stringify({ candidates: [{ finishReason: "STOP" }] }),
      JSON.stringify({
        candidates: [{ finishReason: "STOP", content: { parts: [] } }],
      }),
      JSON.stringify({
        candidates: [{ finishReason: "STOP", content: { parts: [{ text: 5 }] } }],
      }),
    ];
    for (const raw of bodies) {
      const logs: string[] = [];
      const { fetch } = makeFetch(async () => new Response(raw, { status: 200 }));
      const describe = makeDescriber(fetch, logs);

      expect(await describe(sampleReport())).toBeNull();
      expect(logs).toEqual(["malformed response"]);
    }
  });

  it("returns null and logs for empty, too long and url descriptions", async () => {
    const cases: Array<[string, string]> = [
      ["   ", "empty description"],
      ["a".repeat(201), "description too long"],
      ["go to https://example.com", "description contains a url"],
    ];
    for (const [text, reason] of cases) {
      const logs: string[] = [];
      const { fetch } = makeFetch(async () => responseWith(text));
      const describe = makeDescriber(fetch, logs);

      expect(await describe(sampleReport())).toBeNull();
      expect(logs).toEqual([reason]);
    }
  });

  it("returns null on HTTP errors without retrying and logs only the status", async () => {
    const logs: string[] = [];
    const { fetch, calls } = makeFetch(
      async () =>
        new Response(`${SECRET_BODY} ${KEY}`, { status: 503 }),
    );
    const describe = makeDescriber(fetch, logs);

    expect(await describe(sampleReport())).toBeNull();
    expect(calls).toHaveLength(1);
    expect(logs).toEqual(["HTTP 503"]);
    expect(logs.join(" ")).not.toContain(SECRET_BODY);
    expect(logs.join(" ")).not.toContain(KEY);
  });

  it("returns null on network errors and logs only the error name", async () => {
    const logs: string[] = [];
    const { fetch } = makeFetch(async () => {
      const error = new TypeError(`${SECRET_BODY} ${KEY}`);
      throw error;
    });
    const describe = makeDescriber(fetch, logs);

    expect(await describe(sampleReport())).toBeNull();
    expect(logs).toEqual(["TypeError"]);
    expect(logs.join(" ")).not.toContain(KEY);
    expect(logs.join(" ")).not.toContain(SECRET_BODY);
  });

  it("times out when fetch never resolves and logs TimeoutError", async () => {
    const logs: string[] = [];
    const { fetch, calls } = makeFetch(() => new Promise<Response>(() => {}));
    const describe = makeDescriber(fetch, logs, { timeoutMs: 20 });

    expect(await describe(sampleReport())).toBeNull();
    expect(calls).toHaveLength(1);
    expect(logs).toEqual(["TimeoutError"]);
  });

  it("times out while reading the body and aborts the request", async () => {
    const logs: string[] = [];
    let signal: AbortSignal | undefined;
    const { fetch } = makeFetch(async (_url, init) => {
      signal = init.signal ?? undefined;
      return new Response(new ReadableStream({ start() {} }), { status: 200 });
    });
    const describe = makeDescriber(fetch, logs, { timeoutMs: 20 });

    expect(await describe(sampleReport())).toBeNull();
    expect(logs).toEqual(["TimeoutError"]);
    expect(signal?.aborted).toBe(true);
  });

  it("returns null without fetching when the api key is missing or blank", async () => {
    for (const apiKey of ["", "   "]) {
      const logs: string[] = [];
      const { fetch, calls } = makeFetch(async () => responseWith("wind."));
      const describe = makeDescriber(fetch, logs, { apiKey });

      expect(await describe(sampleReport())).toBeNull();
      expect(calls).toHaveLength(0);
      expect(logs).toEqual([]);
    }
  });

  it("returns null and logs for an invalid model name", async () => {
    const logs: string[] = [];
    const { fetch, calls } = makeFetch(async () => responseWith("wind."));
    const describe = makeDescriber(fetch, logs, { model: "bad/model" });

    expect(await describe(sampleReport())).toBeNull();
    expect(calls).toHaveLength(0);
    expect(logs).toEqual(["invalid model name"]);
  });

  it("never logs the key or response body across failures", async () => {
    const logs: string[] = [];
    const secretError = new Error(`${SECRET_BODY} ${KEY}`);
    const failureCases: Array<() => Promise<Response>> = [
      async () => new Response(`${SECRET_BODY} ${KEY}`, { status: 500 }),
      async () => new Response(`${SECRET_BODY} ${KEY}`, { status: 200 }),
      async () => {
        throw secretError;
      },
      () => new Promise<Response>(() => {}),
      async () =>
        responseWith(`${"a".repeat(150)} ${KEY} ${SECRET_BODY} ${"b".repeat(60)}`),
      async () => responseWith(`${SECRET_BODY} https://example.com/${KEY}`),
    ];
    for (const respond of failureCases) {
      const { fetch } = makeFetch(respond);
      const describe = makeDescriber(fetch, logs, { timeoutMs: 20 });
      expect(await describe(sampleReport())).toBeNull();
    }

    expect(logs.length).toBeGreaterThan(0);
    for (const line of logs) {
      expect(line).not.toContain(KEY);
      expect(line).not.toContain(SECRET_BODY);
      expect(line).not.toContain(SECRET_CHANNEL);
      expect(line).not.toContain(SECRET_TIMEZONE);
    }
  });
});

describe("model settings", () => {
  it("defaults to gemini-3.5-flash-lite", () => {
    expect(DEFAULT_GEMINI_MODEL).toBe("gemini-3.5-flash-lite");
  });

  it("validates model names with the allowed characters", () => {
    expect(isValidModelName("gemini-3.5-flash-lite")).toBe(true);
    expect(isValidModelName("gemini-3.1-pro-preview")).toBe(true);
    expect(isValidModelName("Model.1-test")).toBe(true);
    for (const bad of [
      "",
      "gemini/3.5",
      "gemini 3.5",
      "gemini_3.5",
      "gemini:3.5",
      "https://example.com",
      "gemini\n3.5",
    ]) {
      expect(isValidModelName(bad)).toBe(false);
    }
  });
});

describe("DESCRIBER_SYSTEM_PROMPT", () => {
  it("states the output rules and safety limits", () => {
    expect(DESCRIBER_SYSTEM_PROMPT).toContain(
      "You are a soft, silly, slightly dramatic friend who watches the weather in slack channels and texts casually.",
    );
    expect(DESCRIBER_SYSTEM_PROMPT).toContain(
      "light wind or weather imagery",
    );
    expect(DESCRIBER_SYSTEM_PROMPT).toContain('",,," or ":3"');
    expect(DESCRIBER_SYSTEM_PROMPT).toContain("One sentence only");
    expect(DESCRIBER_SYSTEM_PROMPT).toContain("All lowercase");
    expect(DESCRIBER_SYSTEM_PROMPT).toContain("Under 160 characters");
    expect(DESCRIBER_SYSTEM_PROMPT).toContain("Do not invent facts or numbers");
    expect(DESCRIBER_SYSTEM_PROMPT).toContain("Tease the channel itself, never the people");
    expect(DESCRIBER_SYSTEM_PROMPT).toContain("No slurs, sexual content, self-harm, or real tragedies");
    expect(DESCRIBER_SYSTEM_PROMPT).toContain("No emoji, no markdown, no links, and no mentions");
  });
});

describe("describeSafely", () => {
  it("returns the description or null when missing", async () => {
    expect(await describeSafely(undefined, sampleReport())).toBeNull();
    expect(await describeSafely(async () => null, sampleReport())).toBeNull();
    expect(await describeSafely(async () => "", sampleReport())).toBeNull();
    expect(await describeSafely(async () => "a wind quip.", sampleReport())).toBe(
      "a wind quip.",
    );
  });

  it("swallows failures, logs them and returns null", async () => {
    const boom = new Error("boom");
    const logged: unknown[] = [];
    const result = await describeSafely(
      async () => {
        throw boom;
      },
      sampleReport(),
      (error) => logged.push(error),
    );

    expect(result).toBeNull();
    expect(logged).toEqual([boom]);
  });

  it("never throws when logging fails", async () => {
    const result = await describeSafely(
      async () => {
        throw new Error("boom");
      },
      sampleReport(),
      () => {
        throw new Error("log boom");
      },
    );

    expect(result).toBeNull();
  });
});
