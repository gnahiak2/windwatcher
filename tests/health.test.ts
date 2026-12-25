import { afterEach, describe, expect, it } from "bun:test";
import { HTTPReceiver, LogLevel } from "@slack/bolt";
import { HEALTH_PATH, createHealthRoutes } from "../src/health.js";

const SIGNING_SECRET = "fake-signing-secret-for-tests";
const EVENTS_PATH = "/slack/windwatcher/events";

interface StartOptions {
  checkSlack: () => Promise<unknown>;
  now?: () => number;
  cacheMs?: number;
  timeoutMs?: number;
  logFailure?: (error: unknown) => void;
  logRecovery?: () => void;
}

let receiver: HTTPReceiver | undefined;

async function startReceiver(options: StartOptions): Promise<string> {
  const routes = createHealthRoutes({
    now: () => 0,
    ...options,
  });
  receiver = new HTTPReceiver({
    signingSecret: SIGNING_SECRET,
    endpoints: [EVENTS_PATH],
    customRoutes: routes,
    logLevel: LogLevel.ERROR,
  });
  const server = await receiver.start(0);
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("expected receiver to listen on a TCP port");
  }
  return `http://127.0.0.1:${address.port}`;
}

function makeClock(start = 0): { now: () => number; advance: (ms: number) => void } {
  let current = start;
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
  };
}

afterEach(async () => {
  if (receiver !== undefined) {
    await receiver.stop();
    receiver = undefined;
  }
});

describe("health route", () => {
  it("GET returns 200 with ok body and plain text no-store headers when Slack is healthy", async () => {
    const url = await startReceiver({ checkSlack: async () => ({ ok: true }) });

    const res = await fetch(`${url}${HEALTH_PATH}`);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toBe("ok\n");
  });

  it("GET returns 503 without leaking the error text when the check rejects", async () => {
    const url = await startReceiver({
      checkSlack: async () => {
        throw new Error("top-secret-token-ish failure detail");
      },
    });

    const res = await fetch(`${url}${HEALTH_PATH}`);
    const body = await res.text();

    expect(res.status).toBe(503);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(body).toBe("slack check failed\n");
    expect(body).not.toContain("top-secret");
  });

  it("GET returns 503 within the timeout when the check never settles", async () => {
    const url = await startReceiver({
      checkSlack: () => new Promise(() => {}),
      timeoutMs: 30,
    });

    const started = Date.now();
    const res = await fetch(`${url}${HEALTH_PATH}`);
    const elapsed = Date.now() - started;

    expect(res.status).toBe(503);
    expect(await res.text()).toBe("slack check failed\n");
    expect(elapsed).toBeLessThan(1000);
  });

  it("HEAD returns the same status with an empty body for both states", async () => {
    const okUrl = await startReceiver({ checkSlack: async () => ({ ok: true }) });

    const okRes = await fetch(`${okUrl}${HEALTH_PATH}`, { method: "HEAD" });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(okRes.headers.get("cache-control")).toBe("no-store");
    expect(await okRes.text()).toBe("");

    await receiver?.stop();
    receiver = undefined;

    const failingUrl = await startReceiver({
      checkSlack: async () => {
        throw new Error("nope");
      },
    });

    const failingRes = await fetch(`${failingUrl}${HEALTH_PATH}`, { method: "HEAD" });
    expect(failingRes.status).toBe(503);
    expect(failingRes.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(failingRes.headers.get("cache-control")).toBe("no-store");
    expect(await failingRes.text()).toBe("");
  });

  it("simultaneous requests share one in-flight check", async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const url = await startReceiver({
      checkSlack: async () => {
        calls += 1;
        await gate;
      },
    });

    const first = fetch(`${url}${HEALTH_PATH}`);
    const second = fetch(`${url}${HEALTH_PATH}`);
    await Bun.sleep(50);
    expect(calls).toBe(1);
    release();

    const responses = await Promise.all([first, second]);
    expect(responses.map((r) => r.status)).toEqual([200, 200]);
    expect(calls).toBe(1);
  });

  it("caches success and rechecks after 30 seconds", async () => {
    const clock = makeClock();
    let calls = 0;
    const url = await startReceiver({
      checkSlack: async () => {
        calls += 1;
      },
      now: clock.now,
    });

    expect((await fetch(`${url}${HEALTH_PATH}`)).status).toBe(200);
    expect(calls).toBe(1);

    clock.advance(29_000);
    expect((await fetch(`${url}${HEALTH_PATH}`)).status).toBe(200);
    expect(calls).toBe(1);

    clock.advance(1_000);
    expect((await fetch(`${url}${HEALTH_PATH}`)).status).toBe(200);
    expect(calls).toBe(2);
  });

  it("caches failures too and recovers from 503 to 200 after the cache expires", async () => {
    const clock = makeClock();
    let calls = 0;
    let healthy = false;
    const url = await startReceiver({
      checkSlack: async () => {
        calls += 1;
        if (!healthy) {
          throw new Error("slack down");
        }
      },
      now: clock.now,
    });

    expect((await fetch(`${url}${HEALTH_PATH}`)).status).toBe(503);
    expect(calls).toBe(1);

    clock.advance(29_000);
    expect((await fetch(`${url}${HEALTH_PATH}`)).status).toBe(503);
    expect(calls).toBe(1);

    healthy = true;
    clock.advance(1_000);
    expect((await fetch(`${url}${HEALTH_PATH}`)).status).toBe(200);
    expect(calls).toBe(2);
  });

  it("logs only when the state changes", async () => {
    const clock = makeClock();
    const results = [true, false, false, true, true];
    let index = 0;
    let failures = 0;
    let recoveries = 0;
    const url = await startReceiver({
      checkSlack: async () => {
        const ok = results[index];
        index += 1;
        if (!ok) {
          throw new Error("slack down");
        }
      },
      now: clock.now,
      logFailure: () => {
        failures += 1;
      },
      logRecovery: () => {
        recoveries += 1;
      },
    });

    for (let i = 0; i < results.length; i += 1) {
      if (i > 0) {
        clock.advance(30_001);
      }
      const res = await fetch(`${url}${HEALTH_PATH}`);
      expect(res.status).toBe(results[i] ? 200 : 503);
    }

    expect(failures).toBe(1);
    expect(recoveries).toBe(1);
  });

  it("POST to the health path is not 200", async () => {
    const url = await startReceiver({ checkSlack: async () => ({ ok: true }) });

    const res = await fetch(`${url}${HEALTH_PATH}`, { method: "POST" });

    expect(res.status).not.toBe(200);
    expect(res.status).toBe(404);
  });

  it("unsigned POST to the events path is still rejected", async () => {
    const url = await startReceiver({ checkSlack: async () => ({ ok: true }) });

    const res = await fetch(`${url}${EVENTS_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "command=%2Fwindwatcher",
    });

    expect(res.status).toBe(401);
  });
});
