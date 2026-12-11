import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const worker = readFileSync(resolve("public", "m", "sw.js"), "utf8");
const ORIGIN = "https://pc.test";

interface Setup {
  /** The reply to the page request. */
  page?: () => Promise<Response>;
  /** Whether the small "are you there" request gets a reply. */
  pcAnswers?: boolean;
  saved?: string;
  brokenStorage?: boolean;
}

const never = () => new Promise<Response>(() => {});

/** Loads the worker with a fake network and storage, and returns a way to open a page through it. */
function startWorker({ page = never, pcAnswers = false, saved, brokenStorage = false }: Setup) {
  const listeners = new Map<string, (event: unknown) => void>();
  const fetch = vi.fn((_input: unknown, init?: RequestInit) => {
    if (init?.method !== "HEAD") return page();
    if (pcAnswers) return Promise.resolve(new Response(null));
    return new Promise<Response>((_resolve, reject) => {
      init.signal!.addEventListener("abort", () => reject(new Error("aborted")));
    });
  });
  runInNewContext(worker, {
    self: {
      location: { origin: ORIGIN },
      addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    },
    caches: {
      open: async () => {
        if (brokenStorage) throw new Error("UnknownError");
        return { match: async () => (saved === undefined ? undefined : new Response(saved)) };
      },
    },
    fetch,
    Response,
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
  });
  const open = (path: string) => {
    let answer: Promise<Response> | undefined;
    listeners.get("fetch")!({
      request: { method: "GET", mode: "navigate", url: `${ORIGIN}${path}` },
      respondWith: (response: Promise<Response>) => (answer = response),
    });
    return answer!;
  };
  return { open, fetch };
}

describe("opening a phone page through the service worker", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("goes to the saved gallery when the PC never answers", async () => {
    const answer = startWorker({ saved: "saved gallery" }).open("/m/someone?view=1");
    await vi.advanceTimersByTimeAsync(3000);
    const response = await answer;
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/m/offline?offline=1&from=%2Fm%2Fsomeone%3Fview%3D1`);
  });

  it("waits for a slow page as long as the PC is answering", async () => {
    const slow = () => new Promise<Response>((done) => setTimeout(() => done(new Response("live page")), 20_000));
    const answer = startWorker({ page: slow, pcAnswers: true, saved: "saved gallery" }).open("/m");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await (await answer).text()).toBe("live page");
  });

  it("opens the saved gallery without waiting for the PC", async () => {
    const { open, fetch } = startWorker({ saved: "saved gallery" });
    expect(await (await open("/m/offline?offline=1")).text()).toBe("saved gallery");
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["nothing is saved yet", {}],
    ["the phone's storage fails", { brokenStorage: true }],
  ])("shows its own page when %s", async (_name, setup) => {
    for (const path of ["/m", "/m/offline"]) {
      const answer = startWorker(setup).open(path);
      await vi.advanceTimersByTimeAsync(3000);
      expect(await (await answer).text()).toContain("reach your PC");
    }
  });
});
