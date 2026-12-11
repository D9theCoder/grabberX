import { describe, expect, it } from "vitest";
import type { Fetch } from "./api";
import { act, fetchHint, fetchHistory, fetchPaused, fetchRun, fetchSettings, startRun, stopOwnRun } from "./pc";

const session = { baseUrl: "http://pc:3211", token: "t" };
const run = {
  id: "r1",
  account: "alpha",
  site: "x",
  media: "all",
  status: "done",
  stepIndex: 0,
  steps: 1,
  counts: { saved: 1, skipped: 0, failed: 0 },
  position: 0,
  remote: true,
};

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function pcThat(answer: (url: string) => { status?: number; body: unknown }) {
  const calls: Call[] = [];
  const fetchImpl: Fetch = async (url, init) => {
    calls.push({
      url,
      method: init?.method ?? "GET",
      headers: init?.headers as Record<string, string>,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    const { status = 200, body } = answer(url);
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  };
  return { calls, fetchImpl };
}

const flight = (props: object) => `13:${JSON.stringify(["$", "$L1", null, props])}\n`;

describe("asking the PC to do something", () => {
  it("posts the action with the phone's cookie", async () => {
    const pc = pcThat(() => ({ body: { ok: true, runId: "r2" } }));
    await expect(act(session, { action: "run.again", runId: "r1" }, pc.fetchImpl)).resolves.toMatchObject({ runId: "r2" });
    expect(pc.calls[0]).toMatchObject({
      url: "http://pc:3211/m/api/act",
      method: "POST",
      headers: { cookie: "gather_m=t" },
      body: { action: "run.again", runId: "r1" },
    });
  });

  it("passes on the PC's reason", async () => {
    const pc = pcThat(() => ({ status: 403, body: { ok: false, error: "Not allowed." } }));
    await expect(act(session, { action: "runs.stopAll" }, pc.fetchImpl)).rejects.toThrow("Not allowed.");
  });

  it("starts a run with the whole form and stops its own", async () => {
    const pc = pcThat(() => ({ body: { ok: true, runId: "r9" } }));
    const spec = { site: "x", account: "alpha" } as Parameters<typeof startRun>[1];
    await expect(startRun(session, spec, pc.fetchImpl)).resolves.toEqual({ runId: "r9" });
    await stopOwnRun(session, "r9", pc.fetchImpl);
    expect(pc.calls.map((call) => [call.url, call.body])).toEqual([
      ["http://pc:3211/m/api/downloads", { mode: "run", spec }],
      ["http://pc:3211/m/api/downloads/stop", { runId: "r9" }],
    ]);
  });

  it("asks about an account", async () => {
    const pc = pcThat(() => ({ body: { ok: true, hint: { kind: "empty" } } }));
    await fetchHint(session, { site: "x", account: "al pha", folder: "f" }, pc.fetchImpl);
    expect(pc.calls[0]!.url).toBe("http://pc:3211/m/api/downloads/hint?site=x&account=al+pha&folder=f");
  });
});

describe("reading the PC's pages", () => {
  it("asks for the page's data, not the page", async () => {
    const pc = pcThat(() => ({ body: flight({ runs: [run], total: 40, now: 1 }) }));
    await expect(fetchHistory(session, pc.fetchImpl)).resolves.toMatchObject({ total: 40, runs: [{ id: "r1" }] });
    expect(pc.calls[0]).toMatchObject({ url: "http://pc:3211/m/history?_rsc", headers: { rsc: "1", cookie: "gather_m=t" } });
  });

  it("falls back to the newest runs when the History page can't be read", async () => {
    const pc = pcThat((url) => (url.includes("/m/api/") ? { body: { ok: true, canDownload: true, runs: [run] } } : { body: "<html>" }));
    await expect(fetchHistory(session, pc.fetchImpl)).resolves.toMatchObject({ total: null, runs: [{ id: "r1" }] });
  });

  it("reads one run, and knows when it is gone", async () => {
    const found = pcThat(() => ({ body: flight({ run, outcome: null, settings: [["Site", "X"]], log: ["one"], now: 1 }) }));
    await expect(fetchRun(session, "r1", found.fetchImpl)).resolves.toMatchObject({ settings: [["Site", "X"]], log: ["one"] });
    const gone = pcThat(() => ({ body: '14:E{"digest":"NEXT_HTTP_ERROR_FALLBACK;404"}\n' }));
    await expect(fetchRun(session, "r1", gone.fetchImpl)).resolves.toBeNull();
  });

  it("reads the settings, and refuses ones it doesn't understand", async () => {
    const settings = {
      cookies: { browser: "firefox" },
      defaultMedia: "all",
      historyRetention: 200,
      concurrency: 1,
      schedule: { enabled: false, frequency: { kind: "daily", time: "03:00" } },
    };
    const offline = { enabled: true, quality: "high", phoneBudgetMB: 2000, pcCacheMB: 10000, onlyWhenPluggedIn: true };
    const good = pcThat(() => ({ body: flight({ settings, offline }) }));
    await expect(fetchSettings(session, good.fetchImpl)).resolves.toEqual({ settings, offline });
    const odd = pcThat(() => ({ body: flight({ settings: { ...settings, concurrency: "two" }, offline }) }));
    await expect(fetchSettings(session, odd.fetchImpl)).rejects.toThrow("couldn't read");
  });

  it("finds whether an account is paused, also for a folder named like a phone page", async () => {
    const pc = pcThat(() => ({ body: flight({ account: "history", paused: true }) }));
    await expect(fetchPaused(session, "history", pc.fetchImpl)).resolves.toBe(true);
    expect(pc.calls[0]!.url).toBe("http://pc:3211/m?account=history&_rsc");
  });

  it("reports a phone the PC no longer knows", async () => {
    const pc = pcThat(() => ({ status: 401, body: { error: "This phone is no longer paired." } }));
    await expect(fetchSettings(session, pc.fetchImpl)).rejects.toMatchObject({ kind: "unauthorized" });
  });
});
