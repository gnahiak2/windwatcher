import { formatDuration } from "./format.js";
import type { Report } from "./types.js";

export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
export const GEMINI_MODEL_PATTERN = /^[a-z0-9.-]+$/i;
export const DESCRIBER_MAX_OUTPUT_TOKENS = 512;

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_DESCRIPTION_LENGTH = 200;
const URL_PATTERN =
  /(?:[a-z][a-z0-9+.-]*:\/\/\S*|www\.\S*|\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b)/i;

export const DESCRIBER_SYSTEM_PROMPT = [
  "You are a soft, silly, slightly dramatic friend who watches the weather in slack channels and texts casually.",
  "Write one sentence about how dead or alive a slack channel is, using only the aggregate numbers provided.",
  "You do not know the channel name, its messages, or who talks there.",
  "Make it absurd, specific, and cute, with light wind or weather imagery, sometimes with a small \",,,\" or \":3\".",
  "Tease the channel itself, never the people in it.",
  "Rules:",
  "- One sentence only. All lowercase. Under 160 characters.",
  "- Do not invent facts or numbers. Use only the numbers given. If a value is unknown or says not enough messages, do not guess.",
  "- No slurs, sexual content, self-harm, or real tragedies.",
  "- No emoji, no markdown, no links, and no mentions.",
  "- Do not use @, angle brackets, asterisks, underscores, tildes, or backticks.",
  "Output only the sentence and nothing else.",
].join("\n");

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;
export type Describer = (report: Report) => Promise<string | null>;

export interface DescriberOptions {
  apiKey: string;
  model: string;
  fetch?: FetchLike;
  timeoutMs?: number;
  logError?: (reason: string) => void;
}

class Failure extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = reason;
  }
}

export function isValidModelName(model: string): boolean {
  return GEMINI_MODEL_PATTERN.test(model);
}

function roundedDuration(ms: number): string {
  if (ms < 60_000) return "under a minute";
  return formatDuration(ms);
}

function formatBusiestHours(startHour: number | null): string {
  if (startHour === null) return "not enough messages";
  const endHour = (startHour + 3) % 24;
  const start = `${String(startHour).padStart(2, "0")}:00`;
  const end = `${String(endHour).padStart(2, "0")}:00`;
  return `${start}-${end}`;
}

export function buildDescriptionPrompt(report: Report): string {
  const stats = report.stats;
  return [
    `score: ${report.score}/100`,
    `verdict: ${report.verdict}`,
    `window days: ${Math.round(stats.windowDays)}`,
    `messages: ${stats.messages}`,
    `previous messages: ${stats.previousMessages === null ? "unknown" : stats.previousMessages}`,
    `time since last message: ${
      stats.lastMessageMs === null
        ? "none"
        : roundedDuration(report.nowMs - stats.lastMessageMs)
    }`,
    `longest silence: ${roundedDuration(stats.longestSilenceMs)}`,
    `busiest hours: ${formatBusiestHours(stats.busiestStartHour)}`,
  ].join("\n");
}

function isQuote(ch: string): boolean {
  return (
    ch === '"' ||
    ch === "'" ||
    ch === "“" ||
    ch === "”" ||
    ch === "‘" ||
    ch === "’"
  );
}

function stripSurroundingQuotes(text: string): string {
  let result = text;
  while (
    result.length >= 2 &&
    isQuote(result[0]) &&
    isQuote(result[result.length - 1])
  ) {
    result = result.slice(1, -1).trim();
  }
  return result;
}

function cleanDescriptionWithReason(raw: string): {
  text: string | null;
  reason?: string;
} {
  let text = raw.replace(/[`*_~<>@]/g, "");
  text = text.replace(/\s+/g, " ").trim();
  text = stripSurroundingQuotes(text);
  text = text.replace(/\s+/g, " ").trim().toLowerCase();
  if (text.length === 0) {
    return { text: null, reason: "empty description" };
  }
  if (text.length > MAX_DESCRIPTION_LENGTH) {
    return { text: null, reason: "description too long" };
  }
  if (URL_PATTERN.test(text)) {
    return { text: null, reason: "description contains a url" };
  }
  return { text };
}

export function cleanDescription(raw: string): string | null {
  return cleanDescriptionWithReason(raw).text;
}

function extractCandidateText(data: unknown): string {
  if (typeof data !== "object" || data === null) {
    throw new Failure("malformed response");
  }
  const candidates = (data as { candidates?: unknown }).candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) {
    throw new Failure("malformed response");
  }
  const candidate = candidates[0];
  if (typeof candidate !== "object" || candidate === null) {
    throw new Failure("malformed response");
  }
  const finishReason = (candidate as { finishReason?: unknown }).finishReason;
  if (finishReason !== undefined && finishReason !== "STOP") {
    throw new Failure("unexpected finish reason");
  }
  const content = (candidate as { content?: unknown }).content;
  if (typeof content !== "object" || content === null) {
    throw new Failure("malformed response");
  }
  const parts = (content as { parts?: unknown }).parts;
  if (!Array.isArray(parts)) {
    throw new Failure("malformed response");
  }
  let text = "";
  for (const part of parts) {
    if (
      typeof part === "object" &&
      part !== null &&
      typeof (part as { text?: unknown }).text === "string"
    ) {
      text += (part as { text: string }).text;
    }
  }
  if (text.length === 0) {
    throw new Failure("malformed response");
  }
  if (finishReason !== "STOP") {
    throw new Failure("unexpected finish reason");
  }
  return text;
}

function failureReason(error: unknown): string {
  if (error instanceof Failure) return error.reason;
  if (error instanceof Error) return error.name || "Error";
  return "Error";
}

function safeLog(
  logError: ((reason: string) => void) | undefined,
  reason: string,
): void {
  if (!logError) return;
  try {
    logError(reason);
  } catch {
    // logging must never break the describer
  }
}

export function createDescriber(options: DescriberOptions): Describer {
  const apiKey = (options.apiKey ?? "").trim();
  const model = (options.model ?? "").trim();
  const fetchImpl: FetchLike =
    options.fetch ??
    ((url: string, init: RequestInit) => globalThis.fetch(url, init));
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const logError = options.logError;

  if (apiKey.length === 0) {
    return async () => null;
  }
  if (!isValidModelName(model)) {
    return async () => {
      safeLog(logError, "invalid model name");
      return null;
    };
  }

  const url = `${GEMINI_API_BASE}/${model}:generateContent`;

  return async function describe(report: Report): Promise<string | null> {
    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: DESCRIBER_SYSTEM_PROMPT }] },
      contents: [
        {
          role: "user",
          parts: [{ text: buildDescriptionPrompt(report) }],
        },
      ],
      generationConfig: {
        thinkingConfig: { thinkingLevel: "minimal" },
        maxOutputTokens: DESCRIBER_MAX_OUTPUT_TOKENS,
      },
    });

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const work = (async (): Promise<string> => {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body,
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Failure(`HTTP ${response.status}`);
      }
      let data: unknown;
      try {
        data = await response.json();
      } catch {
        throw new Failure("malformed response");
      }
      const raw = extractCandidateText(data);
      const cleaned = cleanDescriptionWithReason(raw);
      if (cleaned.text === null) {
        throw new Failure(cleaned.reason ?? "invalid description");
      }
      return cleaned.text;
    })();

    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Failure("TimeoutError"));
      }, timeoutMs);
    });
    void work.catch(() => {});

    try {
      return await Promise.race([work, timeout]);
    } catch (error) {
      safeLog(logError, failureReason(error));
      return null;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
}

export async function describeSafely(
  describer: Describer | undefined,
  report: Report,
  logError?: (error: unknown) => void,
): Promise<string | null> {
  if (!describer) return null;
  try {
    const description = await describer(report);
    return typeof description === "string" && description.length > 0
      ? description
      : null;
  } catch (error) {
    try {
      logError?.(error);
    } catch {
      // logging must never break a report
    }
    return null;
  }
}
