import { createRequire } from "node:module";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** The shell's page reader with a browser made up for it: what a page says, and what the session is asked. */
const load = createRequire(resolve(__dirname, "../../../../electron/browse.cjs"));
type Page = { url: string; next?: string };
const site = { pages: {} as Record<string, Page>, while: () => {}, cookies: [] as object[] };
const session = {
  asks: null as null | ((details: { url: string }, callback: (answer: { cancel: boolean }) => void) => void),
  hears: [] as unknown[],
  filters: [] as Record<string, string>[],
};

const web = {
  setPermissionRequestHandler: () => {},
  setPermissionCheckHandler: () => {},
  setUserAgent: () => {},
  getUserAgent: () => "A browser",
  on: () => {},
  webRequest: {
    onBeforeRequest: (listener: typeof session.asks) => void (session.asks = listener),
    onResponseStarted: (listener: unknown) => void session.hears.push(listener),
  },
  cookies: {
    get: async (filter: Record<string, string>) => {
      session.filters.push(filter);
      return site.cookies;
    },
  },
};
class BrowserWindow {
  gone = false;
  at = "";
  webContents = {
    id: 1,
    setAudioMuted: () => {},
    setWindowOpenHandler: () => {},
    on: () => {},
    getUserAgent: () => "A browser",
    mainFrame: { framesInSubtree: [] },
    loadURL: async (url: string) => void (this.at = url),
    executeJavaScript: async (code: string) => {
      const want = /grabberxPage\("(\w+)"\); \}\)\(\)$/.exec(code)?.[1];
      if (want === "state") return { check: false, height: 100, at: 100 };
      if (want !== "read") return 1;
      site.while();
      return { title: "", html: "", seen: "", next: null, ...site.pages[this.at] };
    },
  };
  isDestroyed = () => this.gone;
  destroy = () => void (this.gone = true);
}
load.cache[load.resolve("electron")] = Object.assign(Object.create(null), { id: "electron", loaded: true, exports: { BrowserWindow, session: { fromPartition: () => web } } });
const { browse } = load("./browse.cjs") as { browse: (request: { url: string }) => Promise<{ pages?: { url: string }[]; problem?: string; cookies?: object[] }> };

const mayReach = (url: string) => {
  let cancelled = false;
  session.asks!({ url }, ({ cancel }) => (cancelled = cancel));
  return !cancelled;
};
async function read(url: string) {
  const reading = browse({ url });
  let done = false;
  void reading.finally(() => (done = true));
  while (!done) await vi.advanceTimersByTimeAsync(500);
  return reading;
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(session, { hears: [], filters: [] });
  Object.assign(site, { pages: {}, while: () => {}, cookies: [] });
});
afterEach(() => void vi.useRealTimers());

it("may reach the host the person named on their own network, and only while its page is read", async () => {
  const url = "http://192.168.1.5/set";
  const reached: boolean[] = [];
  site.pages[url] = { url };
  site.while = () => reached.push(mayReach("http://192.168.1.5/1.jpg"), mayReach("http://192.168.1.1/"), mayReach("data:image/png,1"));
  expect((await read(url)).pages).toHaveLength(1);
  expect(reached).toEqual([true, false, true]);
  expect(mayReach("http://192.168.1.5/1.jpg")).toBe(false);
  expect(session.hears.at(-1)).toBeNull();
});

it("hands over the cookies of the site it read, and never asks for those of every site", async () => {
  const url = "https://www.a.example/1";
  site.pages[url] = { url, next: "https://www.a.example/2" };
  site.pages["https://www.a.example/2"] = { url: "https://www.a.example/2" };
  site.cookies = [{ name: "passed", value: "1", domain: ".a.example", path: "/", session: true }];
  const answer = await read(url);
  expect(answer.pages).toHaveLength(2);
  expect(answer.cookies).toEqual([{ name: "passed", value: "1", domain: ".a.example", path: "/" }]);
  expect(session.filters).toEqual([{ url }, { domain: "a.example" }]);
});

it("keeps what it read when the page names a next one that is no address, and says so when its own isn't", async () => {
  const url = "https://a.example/1";
  for (const next of ["http://[", "", "nonsense"]) {
    site.pages[url] = { url, next };
    expect((await read(url)).pages).toHaveLength(1);
  }
  expect(await read("http://[")).toMatchObject({ problem: "failed" });
});
