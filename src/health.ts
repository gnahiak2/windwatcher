import type { CustomRoute } from "@slack/bolt";
import type { ServerResponse } from "node:http";

export const HEALTH_PATH = "/slack/windwatcher/healthz";

const DEFAULT_CACHE_MS = 30_000;
const DEFAULT_TIMEOUT_MS = 3_000;

export interface HealthRoutesOptions {
  checkSlack: () => Promise<unknown>;
  now: () => number;
  cacheMs?: number;
  timeoutMs?: number;
  logFailure?: (error: unknown) => void;
  logRecovery?: () => void;
}

function timeoutError(): Error {
  const error = new Error("slack check timed out");
  error.name = "TimeoutError";
  return error;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(timeoutError());
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function sendHealth(res: ServerResponse, status: number, body: string): void {
  try {
    if (res.headersSent) {
      res.end();
      return;
    }
    res.writeHead(status, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(body);
  } catch {
    try {
      res.destroy();
    } catch {
      // nothing left to do
    }
  }
}

export function createHealthRoutes(options: HealthRoutesOptions): CustomRoute[] {
  const {
    checkSlack,
    now,
    cacheMs = DEFAULT_CACHE_MS,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    logFailure = () => {},
    logRecovery = () => {},
  } = options;

  let cached: { ok: boolean; finishedAt: number } | undefined;
  let inFlight: Promise<boolean> | undefined;
  let lastState: "ok" | "fail" | undefined;

  function record(ok: boolean, error: unknown): void {
    if (ok) {
      if (lastState === "fail") {
        try {
          logRecovery();
        } catch {
          // logging must never break the response
        }
      }
      lastState = "ok";
    } else {
      if (lastState !== "fail") {
        try {
          logFailure(error);
        } catch {
          // logging must never break the response
        }
      }
      lastState = "fail";
    }
    cached = { ok, finishedAt: now() };
  }

  async function performCheck(): Promise<boolean> {
    let ok = false;
    let error: unknown;
    try {
      await withTimeout(Promise.resolve().then(() => checkSlack()), timeoutMs);
      ok = true;
    } catch (err) {
      error = err;
    }
    record(ok, error);
    return ok;
  }

  async function isSlackOk(): Promise<boolean> {
    if (cached !== undefined && now() - cached.finishedAt < cacheMs) {
      return cached.ok;
    }
    if (inFlight === undefined) {
      inFlight = performCheck().finally(() => {
        inFlight = undefined;
      });
    }
    try {
      return await inFlight;
    } catch {
      return false;
    }
  }

  async function handle(res: ServerResponse, head: boolean): Promise<void> {
    let ok = false;
    try {
      ok = await isSlackOk();
    } catch {
      ok = false;
    }
    const status = ok ? 200 : 503;
    const body = head ? "" : ok ? "ok\n" : "slack check failed\n";
    sendHealth(res, status, body);
  }

  return [
    {
      path: HEALTH_PATH,
      method: "GET",
      handler: (_req, res) => {
        void handle(res, false);
      },
    },
    {
      path: HEALTH_PATH,
      method: "HEAD",
      handler: (_req, res) => {
        void handle(res, true);
      },
    },
  ];
}
