import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { App } from "@slack/bolt";
import type { BlockAction } from "@slack/bolt";
import { WebClient } from "@slack/web-api";
import { DailyStore, createTicker } from "./schedule.js";
import { buildReport } from "./measure.js";
import {
  DEFAULT_GEMINI_MODEL,
  createDescriber,
  isValidModelName,
  type Describer,
} from "./describer.js";
import { createHandler, renderReport } from "./app.js";
import { createHealthRoutes } from "./health.js";
import { NotInChannelError, createChannelReader } from "./reader.js";
import { OwnPosts } from "./own-posts.js";
import { PICKER_ON_ACTION, PICKER_TIME_ACTION, buildPicker, readPickedTime } from "./picker.js";
import type { ChannelSnapshot } from "./types.js";

const compiled = import.meta.url.startsWith("file:///$bunfs/") || import.meta.url.includes("/~BUN/");
const projectRoot = compiled
  ? process.cwd()
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

dotenv.config({ path: path.resolve(projectRoot, ".env") });

function isMissingOrPlaceholder(value: string | undefined, placeholder: string): boolean {
  if (value === undefined) return true;
  const trimmed = value.trim();
  return trimmed.length === 0 || trimmed === placeholder;
}

const tokenChecks: Array<{ name: string; value: string | undefined; placeholder: string }> = [
  { name: "SLACK_BOT_TOKEN", value: process.env.SLACK_BOT_TOKEN, placeholder: "xoxb-" },
  { name: "SLACK_SIGNING_SECRET", value: process.env.SLACK_SIGNING_SECRET, placeholder: "" },
];

const missing = tokenChecks
  .filter((t) => isMissingOrPlaceholder(t.value, t.placeholder))
  .map((t) => t.name);

if (missing.length > 0) {
  console.error(`Missing or placeholder token: ${missing.join(", ")}`);
  process.exit(1);
}

const botToken = process.env.SLACK_BOT_TOKEN!.trim();
const signingSecret = process.env.SLACK_SIGNING_SECRET!.trim();

const portText = (process.env.PORT ?? "").trim() || "3000";
const port = /^\d+$/.test(portText) ? Number(portText) : NaN;
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`windwatcher: invalid PORT "${portText}": must be an integer between 1 and 65535`);
  process.exit(1);
}

const geminiModel = (process.env.GEMINI_MODEL ?? "").trim() || DEFAULT_GEMINI_MODEL;
if (!isValidModelName(geminiModel)) {
  console.error(
    `windwatcher: invalid GEMINI_MODEL "${geminiModel}": use only letters, digits, dots and dashes`,
  );
  process.exit(1);
}

const geminiApiKey = (process.env.GEMINI_API_KEY ?? "").trim();
let describeReport: Describer = async () => null;
if (geminiApiKey.length > 0) {
  describeReport = createDescriber({
    apiKey: geminiApiKey,
    model: geminiModel,
    logError: (reason) => {
      console.error(`windwatcher: describer: ${reason}`);
    },
  });
}

const dataPath = path.resolve(projectRoot, "data", "daily.json");
const ownPostsPath = path.resolve(projectRoot, "data", "own-posts.json");

let store: DailyStore;
try {
  store = await DailyStore.open(dataPath);
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`windwatcher: could not open settings: ${message}`);
  process.exit(1);
}

let ownPosts: OwnPosts;
try {
  ownPosts = await OwnPosts.open(ownPostsPath);
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`windwatcher: could not open own posts: ${message}`);
  process.exit(1);
}

function getSlackErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const data = (error as { data?: unknown }).data;
  if (typeof data !== "object" || data === null) return undefined;
  const code = (data as { error?: unknown }).error;
  return typeof code === "string" && code.length > 0 ? code : undefined;
}

function describeError(error: unknown): string {
  return getSlackErrorCode(error) ?? (error instanceof Error ? error.name : "Error");
}

function logError(channelId: string, error: unknown): void {
  console.error(`windwatcher: ${channelId}: ${describeError(error)}`);
}

async function recordOwnPost(channelId: string, ts: unknown): Promise<void> {
  if (typeof ts !== "string" || ts.length === 0) return;
  try {
    await ownPosts.add(channelId, ts, Date.now());
  } catch (err) {
    logError(channelId, err);
  }
}

const healthClient = new WebClient(botToken, {
  retryConfig: { retries: 0 },
  timeout: 3000,
  rejectRateLimitedCalls: true,
});

const healthRoutes = createHealthRoutes({
  checkSlack: async () => {
    const result = await healthClient.auth.test();
    if (result.ok !== true) {
      const error = new Error("auth.test failed");
      (error as Error & { data?: { error?: string } }).data = {
        error: result.error ?? "auth_test_failed",
      };
      throw error;
    }
  },
  now: () => Date.now(),
  timeoutMs: 3000,
  logFailure: (error) => {
    console.error(`windwatcher: healthz: ${describeError(error)}`);
  },
  logRecovery: () => {
    console.log("windwatcher: healthz: slack check recovered");
  },
});

async function getTimeZone(client: WebClient, userId: string): Promise<string> {
  const result = await client.users.info({ user: userId });
  const tz = result.user?.tz;
  if (typeof tz !== "string" || tz.length === 0) {
    throw new Error("missing timezone");
  }
  return tz;
}

const app = new App({
  token: botToken,
  signingSecret,
  socketMode: false,
  endpoints: ["/slack/windwatcher/events"],
  customRoutes: healthRoutes,
  deferInitialization: true,
});

const readChannelCached = createChannelReader(app.client, (channelId, ts) =>
  ownPosts.has(channelId, ts),
);

async function readChannelMeasured(channelId: string): Promise<ChannelSnapshot> {
  const startedAt = Date.now();
  const snapshot = await readChannelCached(channelId, startedAt);
  const elapsedMs = Date.now() - startedAt;
  console.log(`windwatcher: ${channelId}: read in ${elapsedMs}ms`);
  return snapshot;
}

const handler = createHandler({
  readChannel: (channelId: string) => readChannelMeasured(channelId),
  getTimeZone: (userId: string) => getTimeZone(app.client, userId),
  postMessage: async (channelId: string, text: string) => {
    const result = await app.client.chat.postMessage({ channel: channelId, text });
    await recordOwnPost(channelId, result.ts);
  },
  isNotInChannel: (error: unknown) => error instanceof NotInChannelError,
  store,
  now: () => Date.now(),
  logError,
  describeReport,
});

app.command("/windwatcher", async ({ command, ack, respond }) => {
  await ack();
  await handler({
    text: command.text,
    channelId: command.channel_id,
    userId: command.user_id,
    reply: async (text: string) => {
      await respond({ text, response_type: "ephemeral" });
    },
    replyPicker: async (initialTime: string) => {
      await respond({ ...buildPicker(initialTime), response_type: "ephemeral" });
    },
  });
});

app.action(PICKER_TIME_ACTION, async ({ ack }) => {
  await ack();
});

app.action(PICKER_ON_ACTION, async ({ ack, body, respond }) => {
  await ack();

  if (body.type !== "block_actions") {
    return;
  }

  const channelId = body.channel?.id;
  if (channelId === undefined) {
    return;
  }

  const userId = body.user.id;
  const selectedTime = readPickedTime(body.state);

  const reply = async (text: string): Promise<void> => {
    try {
      await respond({ text, response_type: "ephemeral", replace_original: false });
    } catch (err) {
      logError(channelId, err);
    }
  };

  if (selectedTime === null) {
    await reply("mrrp, pick a time first :3");
    return;
  }

  await handler({
    text: `on ${selectedTime}`,
    channelId,
    userId,
    reply,
    replyPicker: async (initialTime: string) => {
      try {
        await respond({ ...buildPicker(initialTime), response_type: "ephemeral", replace_original: false });
      } catch (err) {
        logError(channelId, err);
      }
    },
  });
});

const ticker = createTicker({
  store,
  post: async (channelId: string) => {
    const snapshot = await readChannelMeasured(channelId);
    const timeZone = store.get(channelId)?.timeZone ?? "UTC";
    const report = buildReport(snapshot, timeZone);
    const text = await renderReport(report, describeReport, (err) =>
      logError(channelId, err),
    );
    const result = await app.client.chat.postMessage({ channel: channelId, text });
    await recordOwnPost(channelId, result.ts);
  },
  now: () => Date.now(),
  logError,
});

let interval: ReturnType<typeof setInterval> | undefined;
let shuttingDown = false;

async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  if (interval !== undefined) {
    clearInterval(interval);
    interval = undefined;
  }
  try {
    await app.stop();
  } catch (err) {
    console.error(`windwatcher: shutdown: ${describeError(err)}`);
  } finally {
    process.exit(0);
  }
}

process.on("SIGINT", () => {
  void shutdown();
});
process.on("SIGTERM", () => {
  void shutdown();
});

const TOKEN_ERROR_CODES = new Set([
  "invalid_auth",
  "not_authed",
  "token_revoked",
  "account_inactive",
]);

function isTokenError(code: string | undefined): boolean {
  return code !== undefined && TOKEN_ERROR_CODES.has(code);
}

async function tickSafely(): Promise<void> {
  try {
    await ticker.tick();
  } catch (err) {
    console.error(`windwatcher: tick: ${describeError(err)}`);
  }
}

try {
  await app.init();
  await app.start(port);
} catch (err) {
  console.error(`windwatcher: could not connect to Slack: ${describeError(err)}`);
  if (isTokenError(getSlackErrorCode(err))) {
    console.error("check SLACK_BOT_TOKEN and SLACK_SIGNING_SECRET in .env.");
  }
  process.exit(1);
}

console.log(
  `mrrp~ windwatcher is listening on port ${port} at /slack/windwatcher/events! press ctrl+c to stop :3`,
);

await tickSafely();
interval = setInterval(() => {
  void tickSafely();
}, 60_000);
