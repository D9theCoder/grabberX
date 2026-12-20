import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { proxy } from "@/proxy";

afterEach(() => vi.unstubAllEnvs());

const ask = (path: string, headers: Record<string, string> = {}) =>
  proxy(new NextRequest(`http://127.0.0.1:3210${path}`, { headers: { host: "127.0.0.1:3210", ...headers } }));

const passes = (response: Response) => response.status !== 403;

describe("proxy", () => {
  it("refuses a foreign or rebinding Host, whatever else the request carries", () => {
    for (const host of ["evil.example", "evil.example:3210", "127.0.0.1:3210.evil.example", "192.168.1.10:3210", "localhost:4000"]) {
      expect(ask("/api/media", { host }).status).toBe(403);
    }
    expect(passes(ask("/library", { host: "localhost:3210" }))).toBe(true);
  });

  it("refuses what a browser says came from another site, and lets the app's own pages and typed addresses through", () => {
    for (const site of ["cross-site", "same-site"]) expect(ask("/api/media?account=a&path=b", { "sec-fetch-site": site }).status).toBe(403);
    for (const site of ["same-origin", "none"]) expect(passes(ask("/api/media", { "sec-fetch-site": site }))).toBe(true);
    // The phone gateway and the shell send no Sec-Fetch headers.
    expect(passes(ask("/api/media"))).toBe(true);
  });

  describe("with the shell's per-launch key", () => {
    const KEY = "k".repeat(43);

    it("answers only requests that carry it", () => {
      vi.stubEnv("GATHER_LOCAL_KEY", KEY);
      expect(passes(ask("/library", { "x-gather-local": KEY }))).toBe(true);
      for (const given of [undefined, "", "wrong", KEY.slice(1), `${KEY}x`]) {
        expect(ask("/library", given === undefined ? {} : { "x-gather-local": given }).status).toBe(403);
      }
      // A server action from another program, with the right Host and Origin, is still refused.
      expect(ask("/settings", { origin: "http://127.0.0.1:3210", "next-action": "abc" }).status).toBe(403);
      expect(ask("/_next/static/chunks/app.js").status).toBe(403);
    });

    it("leaves the health check open for the shell to see the server come up", () => {
      vi.stubEnv("GATHER_LOCAL_KEY", KEY);
      expect(passes(ask("/api/health"))).toBe(true);
    });

    it("checks nothing when no key is set (npm run dev, the tests)", () => {
      expect(passes(ask("/library"))).toBe(true);
    });
  });
});
