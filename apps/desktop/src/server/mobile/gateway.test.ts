import { createServer } from "node:http";
import type { IncomingHttpHeaders, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classifyRoute, readSessionCookie, safePathname, startGateway } from "@/server/mobile/gateway";
import type { GatewayHandle } from "@/server/mobile/gateway";

describe("safePathname", () => {
  it.each([
    ["/m", "/m"],
    ["/m/pair?x=1", "/m/pair"],
    ["/api/media?account=a&path=b%2Fc.jpg", "/api/media"],
    ["/m/%E6%97%A5%E6%9C%AC", "/m/%E6%97%A5%E6%9C%AC"],
  ])("accepts %s", (raw, expected) => {
    expect(safePathname(raw)).toBe(expected);
  });

  it.each([
    "",
    "m",
    "//evil.example/m",
    "/m/../settings",
    "/m/%2e%2e/settings",
    "/m/%2E%2E/settings",
    "/m/a%2Fb",
    "/m/a%5Cb",
    "/m/a\\b",
    "/m/%00",
    "/m/%zz",
    "/m/./x",
  ])("rejects %j", (raw) => {
    expect(safePathname(raw)).toBeNull();
  });
});

describe("classifyRoute", () => {
  it("lets media through behind a session, and no pages", () => {
    expect(classifyRoute("HEAD", "/api/media?account=a&path=b.jpg")).toBe("session");
    expect(classifyRoute("GET", "/api/media/poster?account=a&path=b.mp4")).toBe("blocked");
    for (const path of ["/m", "/m/acct", "/m/history", "/m/settings", "/m/offline", "/m/sw.js", "/manifest.webmanifest", "/_next/static/chunks/app.js"]) {
      expect(classifyRoute("GET", path), path).toBe("blocked");
    }
  });

  it("routes the read-only history, run, settings, and account endpoints", () => {
    expect(classifyRoute("GET", "/m/api/history")).toBe("history");
    expect(classifyRoute("HEAD", "/m/api/history")).toBe("history");
    expect(classifyRoute("GET", "/m/api/history/2026-01-01-abc")).toBe("run");
    expect(classifyRoute("GET", "/m/api/settings")).toBe("settings");
    expect(classifyRoute("GET", "/m/api/account?account=alice")).toBe("account");
    expect(classifyRoute("GET", "/m/api/history/a/b")).toBe("blocked");
    expect(classifyRoute("GET", "/m/api/history/%2e%2e")).toBe("blocked");
    for (const path of ["/m/api/history", "/m/api/history/abc", "/m/api/settings", "/m/api/account"]) {
      expect(classifyRoute("POST", path), path).toBe("blocked");
      expect(classifyRoute("DELETE", path), path).toBe("blocked");
    }
  });

  it("routes the processed videos, with one POST to make one", () => {
    expect(classifyRoute("GET", "/m/api/smooth")).toBe("smooth");
    expect(classifyRoute("GET", "/m/api/smooth/file?key=abc")).toBe("smooth-file");
    expect(classifyRoute("HEAD", "/m/api/smooth/file")).toBe("smooth-file");
    for (const path of ["/m/api/smooth", "/m/api/smooth/file"]) {
      expect(classifyRoute("POST", path), path).toBe("blocked");
      expect(classifyRoute("DELETE", path), path).toBe("blocked");
    }
    expect(classifyRoute("GET", "/m/api/smooth/info?path=a")).toBe("smooth-info");
    expect(classifyRoute("GET", "/m/api/smooth/stream?path=a")).toBe("smooth-stream");
    expect(classifyRoute("POST", "/m/api/smooth/make")).toBe("smooth-make");
    expect(classifyRoute("GET", "/m/api/smooth/make")).toBe("blocked");
    expect(classifyRoute("POST", "/m/api/smooth/stream")).toBe("blocked");
    expect(classifyRoute("GET", "/m/api/smooth/lsfg?bundle=1")).toBe("smooth-lsfg");
    expect(classifyRoute("POST", "/m/api/smooth/lsfg")).toBe("blocked");
    // The desktop's own routes stay out of a phone's reach.
    expect(classifyRoute("GET", "/api/smooth/library")).toBe("blocked");
    expect(classifyRoute("GET", "/api/smooth/file?key=abc")).toBe("blocked");
  });

  it("routes mobile download status and write endpoints separately from proxied pages", () => {
    expect(classifyRoute("GET", "/m/api/downloads")).toBe("downloads-status");
    expect(classifyRoute("HEAD", "/m/api/downloads")).toBe("downloads-status");
    expect(classifyRoute("POST", "/m/api/downloads")).toBe("downloads-start");
    expect(classifyRoute("POST", "/m/api/downloads/stop")).toBe("downloads-stop");
    expect(classifyRoute("GET", "/m/api/favorites")).toBe("favorites-access");
    expect(classifyRoute("POST", "/m/api/favorites")).toBe("favorites-set");
    expect(classifyRoute("GET", "/m/api/access")).toBe("access");
    expect(classifyRoute("POST", "/m/api/access")).toBe("blocked");
    expect(classifyRoute("POST", "/m/api/act")).toBe("act");
    expect(classifyRoute("GET", "/m/api/act")).toBe("blocked");
    expect(classifyRoute("POST", "/m/api/act/../downloads")).toBe("blocked");
    expect(classifyRoute("DELETE", "/m/api/favorites")).toBe("blocked");
    expect(classifyRoute("POST", "/m/api/favorites/all")).toBe("blocked");
    expect(classifyRoute("DELETE", "/m/api/downloads")).toBe("blocked");
    expect(classifyRoute("PUT", "/m/api/downloads")).toBe("blocked");
    expect(classifyRoute("GET", "/m/api/pair")).toBe("blocked");
    expect(classifyRoute("GET", "/m/api/downloads/stop")).toBe("blocked");
    expect(classifyRoute("GET", "/m/api/downloads/hint?site=x&account=a")).toBe("downloads-hint");
    expect(classifyRoute("HEAD", "/m/api/downloads/hint")).toBe("downloads-hint");
    expect(classifyRoute("POST", "/m/api/downloads/hint")).toBe("blocked");
    expect(classifyRoute("GET", "/m/api/other")).toBe("blocked");
  });

  it("allows read-only offline index, plan, thumb, and file", () => {
    expect(classifyRoute("GET", "/m/api/offline/index")).toBe("offline-index");
    expect(classifyRoute("HEAD", "/m/api/offline/index")).toBe("offline-index");
    expect(classifyRoute("GET", "/m/api/offline/index?since=abc")).toBe("offline-index");
    expect(classifyRoute("GET", "/m/api/offline/plan")).toBe("offline-plan");
    expect(classifyRoute("HEAD", "/m/api/offline/plan")).toBe("offline-plan");
    expect(classifyRoute("GET", "/m/api/offline/plan?since=4&epoch=abc")).toBe("offline-plan");
    expect(classifyRoute("GET", "/m/api/offline/thumb?account=a&path=Image%2F1.jpg")).toBe("offline-thumb");
    expect(classifyRoute("HEAD", "/m/api/offline/thumb?account=a&path=Image%2F1.jpg")).toBe("offline-thumb");
    expect(classifyRoute("GET", "/m/api/offline/file?account=a&path=Image%2F1.jpg&v=1")).toBe("offline-file");
    expect(classifyRoute("HEAD", "/m/api/offline/file?account=a&path=Image%2F1.jpg&v=1")).toBe("offline-file");
    expect(classifyRoute("POST", "/m/api/offline/index")).toBe("blocked");
    expect(classifyRoute("POST", "/m/api/offline/plan")).toBe("blocked");
    expect(classifyRoute("DELETE", "/m/api/offline/plan")).toBe("blocked");
    expect(classifyRoute("POST", "/m/api/offline/thumb")).toBe("blocked");
    expect(classifyRoute("POST", "/m/api/offline/file")).toBe("blocked");
    expect(classifyRoute("DELETE", "/m/api/offline/file")).toBe("blocked");
    expect(classifyRoute("DELETE", "/m/api/offline/index")).toBe("blocked");
    expect(classifyRoute("GET", "/m/api/offline/unknown")).toBe("blocked");
  });

  it("answers the pairing link and the certificate without a session", () => {
    expect(classifyRoute("GET", "/m/pair")).toBe("pair-page");
    expect(classifyRoute("GET", "/m/ca.crt")).toBe("ca");
  });

  it("lets only the zip request through as a POST, behind a session", () => {
    expect(classifyRoute("POST", "/api/media/zip")).toBe("session");
    expect(classifyRoute("GET", "/api/media/zip")).toBe("blocked");
    expect(classifyRoute("POST", "/api/media/dims")).toBe("blocked");
    expect(classifyRoute("PUT", "/api/media/zip")).toBe("blocked");
  });

  it("answers the two POST routes itself", () => {
    expect(classifyRoute("POST", "/m/api/pair")).toBe("pair");
    expect(classifyRoute("POST", "/m/api/logout")).toBe("logout");
  });

  it.each([
    ["GET", "/"],
    ["GET", "/library"],
    ["GET", "/library/someone"],
    ["GET", "/history"],
    ["GET", "/settings"],
    ["GET", "/settings?tab=drive"],
    ["POST", "/settings?tab=drive"],
    ["GET", "/m/api/drive"],
    ["POST", "/m/api/drive"],
    ["GET", "/welcome"],
    ["GET", "/api/runs"],
    ["GET", "/api/runs/abc/events"],
    ["GET", "/api/open-folder"],
    ["GET", "/api/health"],
    ["GET", "/_next/image?url=%2Fx"],
    ["GET", "/_next/data/x.json"],
    ["GET", "/mobile"],
    ["GET", "/api/media/other"],
  ])("blocks %s %s", (method, url) => {
    expect(classifyRoute(method, url)).toBe("blocked");
  });

  it.each(["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])("blocks %s on the media and page routes", (method) => {
    expect(classifyRoute(method, "/api/media")).toBe("blocked");
    expect(classifyRoute(method, "/m")).toBe("blocked");
    expect(classifyRoute(method, "/m/acct")).toBe("blocked");
  });

  it("blocks a Server Action call on a mobile page", () => {
    expect(classifyRoute("POST", "/m")).toBe("blocked");
    expect(classifyRoute("POST", "/m/acct/Image")).toBe("blocked");
  });
});

describe("readSessionCookie", () => {
  it("finds the cookie among others", () => {
    expect(readSessionCookie("a=1; gather_m=abc123; b=2")).toBe("abc123");
  });
  it("returns null when it is absent or empty", () => {
    expect(readSessionCookie(undefined)).toBeNull();
    expect(readSessionCookie("a=1")).toBeNull();
    expect(readSessionCookie("gather_m=")).toBeNull();
    expect(readSessionCookie("xgather_m=abc")).toBeNull();
  });
});

describe("the running gateway", () => {
  let upstream: Server;
  let gateway: GatewayHandle;
  let seen: { url?: string; method?: string; headers: IncomingHttpHeaders }[];
  const VIDEO = Buffer.from("0123456789".repeat(10));

  beforeEach(async () => {
    seen = [];
    upstream = createServer((req, res) => {
      seen.push({ url: req.url, method: req.method, headers: req.headers });
      if (req.url?.startsWith("/api/media")) {
        const range = req.headers.range;
        if (range === "bytes=10-19") {
          res.writeHead(206, { "content-type": "video/mp4", "content-range": "bytes 10-19/100", "set-cookie": "leak=1" });
          res.end(VIDEO.subarray(10, 20));
          return;
        }
        res.writeHead(200, { "content-type": "video/mp4", "content-length": String(VIDEO.length) });
        res.end(VIDEO);
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<p>page</p>");
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const upstreamPort = (upstream.address() as AddressInfo).port;
    gateway = await startGateway({
      port: 0,
      host: "127.0.0.1",
      upstreamPort,
      authorize: (token) => token === "good",
    });
  });

  afterEach(async () => {
    await gateway.close();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  });

  const get = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${gateway.port}${path}`, init);

  it("refuses a session route without a cookie and never reaches the app", async () => {
    const res = await get("/api/media?account=a&path=b.mp4");
    expect(res.status).toBe(401);
    expect(seen).toHaveLength(0);
  });

  it("refuses a wrong cookie", async () => {
    const res = await get("/api/media?account=a&path=b.jpg", { headers: { cookie: "gather_m=bad" } });
    expect(res.status).toBe(401);
    expect(seen).toHaveLength(0);
  });

  it("answers 404 for desktop routes, even with a valid session", async () => {
    for (const path of ["/", "/settings", "/library", "/api/runs", "/api/sync?scope=library", "/api/open-folder", "/m/../settings"]) {
      const res = await get(path, { headers: { cookie: "gather_m=good" } });
      expect(res.status, path).toBe(404);
    }
    expect(seen).toHaveLength(0);
  });

  it("answers 404 for writes, even with a valid session", async () => {
    for (const path of ["/api/media", "/m", "/m/acct", "/api/media/poster"]) {
      const res = await get(path, { method: "POST", body: "x", headers: { cookie: "gather_m=good" } });
      expect(res.status, path).toBe(404);
    }
    expect(seen).toHaveLength(0);
  });

  it("forwards the zip request for a paired phone, and only from its own page", async () => {
    const body = new URLSearchParams({ account: "a", path: "Image", name: "x.png" });
    const post = (headers: Record<string, string>) =>
      get("/api/media/zip", { method: "POST", body, headers: { "content-type": "application/x-www-form-urlencoded", ...headers } });

    expect((await post({})).status).toBe(401);
    expect(
      (await post({ cookie: "gather_m=good", origin: "http://evil.example" })).status,
    ).toBe(403);
    expect(seen).toHaveLength(0);

    const ok = await post({ cookie: "gather_m=good", origin: `http://127.0.0.1:${gateway.port}` });
    expect(ok.status).toBe(200);
    await ok.arrayBuffer();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.method).toBe("POST");
    expect(seen[0]!.headers.origin).toBeUndefined();
    expect(seen[0]!.headers.cookie).toBeUndefined();
  });

  it("refuses an oversized zip request", async () => {
    const res = await get("/api/media/zip", {
      method: "POST",
      body: "x".repeat(2 * 1024 * 1024),
      headers: { "content-type": "text/plain", cookie: "gather_m=good" },
    }).catch(() => null);
    expect(res === null || res.status === 413).toBe(true);
    expect(seen.filter((entry) => entry.method === "POST")).toHaveLength(0);
  });

  it("answers 404 for the pair, download, and offline routes while hooks are not wired", async () => {
    expect((await get("/m/api/pair", { method: "POST", body: "{}" })).status).toBe(404);
    expect((await get("/m/api/downloads", { headers: { cookie: "gather_m=good" } })).status).toBe(404);
    expect((await get("/m/api/downloads", { method: "POST", headers: { cookie: "gather_m=good" }, body: "{}" })).status).toBe(404);
    expect((await get("/m/api/downloads/stop", { method: "POST", headers: { cookie: "gather_m=good" }, body: "{}" })).status).toBe(404);
    expect((await get("/m/api/offline/index", { headers: { cookie: "gather_m=good" } })).status).toBe(404);
    expect((await get("/m/api/offline/plan", { headers: { cookie: "gather_m=good" } })).status).toBe(404);
    expect((await get("/m/api/offline/thumb?account=a&path=b.jpg", { headers: { cookie: "gather_m=good" } })).status).toBe(404);
    expect((await get("/m/api/offline/file?account=a&path=b.jpg", { headers: { cookie: "gather_m=good" } })).status).toBe(404);
  });

  it("requires a valid session on offline index, plan, thumb, and file hooks", async () => {
    const upstreamPort = (upstream.address() as AddressInfo).port;
    let indexHits = 0;
    let planHits = 0;
    let thumbHits = 0;
    let fileHits = 0;
    const offlineGw = await startGateway({
      port: 0,
      host: "127.0.0.1",
      upstreamPort,
      authorize: (token) => token === "good",
      onOfflineIndex: (_req, res) => {
        indexHits += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      },
      onOfflinePlan: (_req, res) => {
        planHits += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      },
      onOfflineThumb: (_req, res) => {
        thumbHits += 1;
        res.writeHead(200, { "content-type": "image/webp" });
        res.end(Buffer.from("webp"));
      },
      onOfflineFile: (_req, res) => {
        fileHits += 1;
        res.writeHead(200, { "content-type": "image/webp" });
        res.end(Buffer.from("full-copy"));
      },
    });
    try {
      const u = (p: string) => `http://127.0.0.1:${offlineGw.port}${p}`;
      expect((await fetch(u("/m/api/offline/index"))).status).toBe(401);
      expect((await fetch(u("/m/api/offline/plan"))).status).toBe(401);
      expect((await fetch(u("/m/api/offline/thumb?account=a&path=1.jpg"))).status).toBe(401);
      expect((await fetch(u("/m/api/offline/file?account=a&path=1.jpg"))).status).toBe(401);
      expect(indexHits).toBe(0);
      expect(planHits).toBe(0);
      expect(thumbHits).toBe(0);
      expect(fileHits).toBe(0);

      expect((await fetch(u("/m/api/offline/index"), { headers: { cookie: "gather_m=good" } })).status).toBe(200);
      expect((await fetch(u("/m/api/offline/plan"), { headers: { cookie: "gather_m=good" } })).status).toBe(200);
      expect((await fetch(u("/m/api/offline/thumb?account=a&path=1.jpg"), { headers: { cookie: "gather_m=good" } })).status).toBe(200);
      expect((await fetch(u("/m/api/offline/file?account=a&path=1.jpg"), { headers: { cookie: "gather_m=good" } })).status).toBe(200);
      expect(indexHits).toBe(1);
      expect(planHits).toBe(1);
      expect(thumbHits).toBe(1);
      expect(fileHits).toBe(1);
    } finally {
      await offlineGw.close();
    }
  });

  it("enforces session, Origin, and canDownload on remote download hooks without leaking to upstream", async () => {
    const upstreamPort = (upstream.address() as AddressInfo).port;
    let allowDownload = false;
    let statusCalls = 0;
    let startCalls = 0;
    let stopCalls = 0;
    const dlGateway = await startGateway({
      port: 0,
      host: "127.0.0.1",
      upstreamPort,
      authorize: (token) => token === "good",
      canDownload: () => allowDownload,
      onDownloadsStatus: (_req, res) => {
        statusCalls += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, canDownload: allowDownload, runs: [] }));
      },
      onDownloadStart: (_req, res) => {
        startCalls += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      },
      onDownloadStop: (_req, res) => {
        stopCalls += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      },
    });

    try {
      const dlUrl = (p: string) => `http://127.0.0.1:${dlGateway.port}${p}`;

      // Media requires a valid session and strips cookie/origin when proxied.
      expect((await fetch(dlUrl("/api/media?account=a&path=b.jpg"))).status).toBe(401);
      const mediaOk = await fetch(dlUrl("/api/media?account=a&path=b.jpg"), {
        headers: { cookie: "gather_m=good", origin: `http://127.0.0.1:${dlGateway.port}` },
      });
      expect(mediaOk.status).toBe(200);
      await mediaOk.arrayBuffer();
      expect(seen.at(-1)?.headers.cookie).toBeUndefined();
      expect(seen.at(-1)?.headers.origin).toBeUndefined();

      // Status GET: session-only, does not require canDownload.
      expect((await fetch(dlUrl("/m/api/downloads"))).status).toBe(401);
      const statusRes = await fetch(dlUrl("/m/api/downloads"), { headers: { cookie: "gather_m=good" } });
      expect(statusRes.status).toBe(200);
      expect(statusCalls).toBe(1);

      // Writes: bad Origin -> 403, missing session -> 401, canDownload false -> 403.
      expect(
        (
          await fetch(dlUrl("/m/api/downloads"), {
            method: "POST",
            headers: { cookie: "gather_m=good", origin: "http://evil.example", "content-type": "application/json" },
            body: "{}",
          })
        ).status,
      ).toBe(403);
      expect((await fetch(dlUrl("/m/api/downloads"), { method: "POST", body: "{}" })).status).toBe(401);
      expect(
        (
          await fetch(dlUrl("/m/api/downloads"), {
            method: "POST",
            headers: { cookie: "gather_m=good", "content-type": "application/json" },
            body: "{}",
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(dlUrl("/m/api/downloads/stop"), {
            method: "POST",
            headers: { cookie: "gather_m=good", "content-type": "application/json" },
            body: "{}",
          })
        ).status,
      ).toBe(403);
      expect(startCalls).toBe(0);
      expect(stopCalls).toBe(0);

      // With canDownload true and matching Origin -> succeeds.
      allowDownload = true;
      expect(
        (
          await fetch(dlUrl("/m/api/downloads"), {
            method: "POST",
            headers: {
              cookie: "gather_m=good",
              origin: `http://127.0.0.1:${dlGateway.port}`,
              "content-type": "application/json",
            },
            body: "{}",
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await fetch(dlUrl("/m/api/downloads/stop"), {
            method: "POST",
            headers: {
              cookie: "gather_m=good",
              origin: `http://127.0.0.1:${dlGateway.port}`,
              "content-type": "application/json",
            },
            body: "{}",
          })
        ).status,
      ).toBe(200);
      expect(startCalls).toBe(1);
      expect(stopCalls).toBe(1);
    } finally {
      await dlGateway.close();
    }
  });

  it("forwards media for a paired phone with Range intact, without the cookie or a forwarded host", async () => {
    const res = await get("/api/media?account=a&path=b.mp4", {
      headers: { cookie: "gather_m=good", range: "bytes=10-19", "x-forwarded-for": "1.2.3.4", "x-gather-admin": "1" },
    });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 10-19/100");
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe("0123456789");
    expect(seen).toHaveLength(1);
    const headers = seen[0]!.headers;
    expect(headers.cookie).toBeUndefined();
    expect(headers["x-forwarded-for"]).toBeUndefined();
    expect(headers["x-gather-admin"]).toBeUndefined();
    expect(headers.host).toMatch(/^127\.0\.0\.1:\d+$/);
    expect(headers.range).toBe("bytes=10-19");
  });

  it("adds security headers and drops set-cookie from the app", async () => {
    const res = await get("/api/media?account=a&path=b.mp4", { headers: { cookie: "gather_m=good", range: "bytes=10-19" } });
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("same-origin");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    await res.arrayBuffer();
  });

  it("tells a browser that followed the pairing link to use the app, without reaching the app", async () => {
    const pair = await get("/m/pair");
    expect(pair.status).toBe(200);
    expect(await pair.text()).toContain("Open the grabberX app on this phone and scan the code from there.");
    expect(seen).toHaveLength(0);
  });

  it("serves both HTTP and HTTPS on the same port and downloads the Root CA at /m/ca.crt", async () => {
    const { generateRootCa, generateLeafCert } = await import("@/server/mobile/tls");
    const { get: httpsGet } = await import("node:https");
    const ca = generateRootCa();
    const leaf = generateLeafCert(ca, ["127.0.0.1"]);
    const upstreamPort = (upstream.address() as AddressInfo).port;
    const tlsGateway = await startGateway({
      port: 0,
      host: "127.0.0.1",
      upstreamPort,
      authorize: (token) => token === "good",
      tls: { key: leaf.keyPem, cert: leaf.certPem, caCertDer: ca.certDer },
    });

    try {
      const caRes = await fetch(`http://127.0.0.1:${tlsGateway.port}/m/ca.crt`);
      expect(caRes.status).toBe(200);
      expect(caRes.headers.get("content-type")).toBe("application/x-x509-ca-cert");
      expect(Buffer.from(await caRes.arrayBuffer()).equals(ca.certDer)).toBe(true);

      const httpsBody = await new Promise<{ status: number; text: string }>((resolve, reject) => {
        const req = httpsGet(
          {
            host: "127.0.0.1",
            port: tlsGateway.port,
            path: "/api/media?account=a&path=b.mp4",
            headers: { cookie: "gather_m=good" },
            ca: ca.certPem,
            rejectUnauthorized: true,
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (c: Buffer) => chunks.push(c));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
          },
        );
        req.on("error", reject);
      });
      expect(httpsBody).toEqual({ status: 200, text: VIDEO.toString() });

      const { connect: tlsConnect } = await import("node:tls");
      const tlsResponse = await new Promise<{ authorized: boolean; statusLine: string }>((resolve, reject) => {
        const sock = tlsConnect({ host: "127.0.0.1", port: tlsGateway.port, ca: ca.certPem, rejectUnauthorized: true }, () => {
          sock.write("GET /m/pair HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n");
        });
        const chunks: Buffer[] = [];
        sock.on("data", (chunk: Buffer) => chunks.push(chunk));
        sock.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve({ authorized: sock.authorized, statusLine: text.split("\r\n", 1)[0] ?? "" });
        });
        sock.on("error", reject);
      });
      expect(tlsResponse).toEqual({ authorized: true, statusLine: "HTTP/1.1 200 OK" });

      const httpPair = await fetch(`http://127.0.0.1:${tlsGateway.port}/m/pair`);
      expect(httpPair.status).toBe(200);
      expect(await httpPair.text()).toContain("Open the grabberX app on this phone and scan the code from there.");
    } finally {
      await tlsGateway.close();
    }
  });

  it("handles fragmented first bytes, refreshes leaf SANs dynamically via ensureHost, and releases peer slots after TLS errors", async () => {
    const { generateRootCa, generateLeafCert } = await import("@/server/mobile/tls");
    const { connect: netConnect } = await import("node:net");
    const { connect: tlsConnect } = await import("node:tls");
    const ca = generateRootCa();
    const initialLeaf = generateLeafCert(ca, []);
    const upstreamPort = (upstream.address() as AddressInfo).port;
    const ensuredHosts: string[] = [];
    const knownHosts = new Set<string>();

    const tlsGateway = await startGateway({
      port: 0,
      host: "127.0.0.1",
      upstreamPort,
      authorize: (token) => token === "good",
      tls: {
        key: initialLeaf.keyPem,
        cert: initialLeaf.certPem,
        caCertDer: ca.certDer,
        ensureHost: (localIp) => {
          if (knownHosts.has(localIp)) return null;
          knownHosts.add(localIp);
          ensuredHosts.push(localIp);
          const refreshed = generateLeafCert(ca, [...knownHosts]);
          return { key: refreshed.keyPem, cert: refreshed.certPem };
        },
      },
    });

    try {
      // Split HTTP request at byte 1 across pauseOnConnect + unshift.
      const splitHttp = await new Promise<string>((resolve, reject) => {
        const sock = netConnect(tlsGateway.port, "127.0.0.1", () => {
          sock.write("G");
          setTimeout(() => sock.write("ET /m/pair HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n"), 20);
        });
        const chunks: Buffer[] = [];
        sock.on("data", (chunk: Buffer) => chunks.push(chunk));
        sock.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        sock.on("error", reject);
      });
      expect(splitHttp).toContain("HTTP/1.1 200 OK");
      expect(splitHttp).toContain("Open the grabberX app on this phone and scan the code from there.");

      // Repeated failed TLS handshakes (> MAX_CONNECTIONS_PER_PEER) and early closes must not leak perPeer slots.
      for (let i = 0; i < 70; i++) {
        await new Promise<void>((resolve) => {
          const bad = tlsConnect({ host: "127.0.0.1", port: tlsGateway.port, rejectUnauthorized: true }, () => bad.destroy());
          bad.on("error", () => resolve());
          bad.on("close", () => resolve());
        });
      }
      for (let i = 0; i < 70; i++) {
        await new Promise<void>((resolve) => {
          const empty = netConnect(tlsGateway.port, "127.0.0.1", () => empty.end());
          empty.on("close", () => resolve());
          empty.on("error", () => resolve());
        });
      }

      const okAfterErrors = await new Promise<{ authorized: boolean; body: string; san: string }>((resolve, reject) => {
        let san = "";
        const sock = tlsConnect({ host: "127.0.0.1", port: tlsGateway.port, ca: ca.certPem, rejectUnauthorized: true }, () => {
          san = sock.getPeerCertificate().subjectaltname ?? "";
          sock.write("GET /m/pair HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n");
        });
        const chunks: Buffer[] = [];
        sock.on("data", (chunk: Buffer) => chunks.push(chunk));
        sock.on("end", () =>
          resolve({ authorized: sock.authorized, body: Buffer.concat(chunks).toString("utf8"), san }),
        );
        sock.on("error", reject);
      });
      expect(okAfterErrors.authorized).toBe(true);
      expect(okAfterErrors.body).toContain("Open the grabberX app on this phone and scan the code from there.");
      expect(ensuredHosts).toContain("127.0.0.1");
      expect(okAfterErrors.san).toContain("IP Address:127.0.0.1");

      const rotated = generateLeafCert(ca, ["100.64.9.9"]);
      tlsGateway.setTlsContext?.({ key: rotated.keyPem, cert: rotated.certPem });
      const rotatedSan = await new Promise<string>((resolve, reject) => {
        const sock = tlsConnect({ host: "127.0.0.1", port: tlsGateway.port, ca: ca.certPem, rejectUnauthorized: true }, () => {
          const san = sock.getPeerCertificate().subjectaltname ?? "";
          sock.end();
          resolve(san);
        });
        sock.on("error", reject);
      });
      expect(rotatedSan).toContain("IP Address:100.64.9.9");
    } finally {
      await tlsGateway.close();
    }
  });

  it("negotiates HTTP/2 (h2) over TLS, multiplexes concurrent streams, and enforces :authority same-origin POST", async () => {
    const { generateRootCa, generateLeafCert } = await import("@/server/mobile/tls");
    const http2 = await import("node:http2");
    const ca = generateRootCa();
    const leaf = generateLeafCert(ca, ["127.0.0.1"]);
    const upstreamPort = (upstream.address() as AddressInfo).port;
    const tlsGateway = await startGateway({
      port: 0,
      host: "127.0.0.1",
      upstreamPort,
      authorize: (token) => token === "good",
      canFavorite: () => true,
      onFavoritesSet: (_req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      },
      tls: { key: leaf.keyPem, cert: leaf.certPem, caCertDer: ca.certDer },
    });

    const client = http2.connect(`https://127.0.0.1:${tlsGateway.port}`, {
      ca: ca.certPem,
      rejectUnauthorized: true,
    });
    try {
      const h2Req = (headers: Record<string, string>, body?: string) =>
        new Promise<{ status: number; body: string }>((resolve, reject) => {
          const stream = client.request(headers);
          let status = 0;
          const chunks: Buffer[] = [];
          stream.on("response", (resHeaders) => {
            status = Number(resHeaders[":status"] ?? 0);
          });
          stream.on("data", (chunk: Buffer) => chunks.push(chunk));
          stream.on("end", () => resolve({ status, body: Buffer.concat(chunks).toString("utf8") }));
          stream.on("error", reject);
          stream.end(body);
        });

      // Multiplex 12 concurrent requests over a single HTTP/2 connection.
      const batch = await Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          h2Req({
            ":method": "GET",
            ":path": `/api/media?account=a&path=${i}.jpg`,
            cookie: "gather_m=good",
          }),
        ),
      );
      expect(batch.every((r) => r.status === 200 && r.body === VIDEO.toString())).toBe(true);

      // Same-origin POST checks `:authority` under HTTP/2.
      const goodPost = await h2Req(
        {
          ":method": "POST",
          ":path": "/m/api/favorites",
          cookie: "gather_m=good",
          origin: `https://127.0.0.1:${tlsGateway.port}`,
        },
        "{}",
      );
      expect(goodPost.status).toBe(200);

      const badOriginPost = await h2Req(
        {
          ":method": "POST",
          ":path": "/m/api/favorites",
          cookie: "gather_m=good",
          origin: "https://evil.example",
        },
        "{}",
      );
      expect(badOriginPost.status).toBe(403);
    } finally {
      client.close();
      await tlsGateway.close();
    }
  });

  it("reports a 502 when the app is down", async () => {
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    const res = await get("/api/media?account=a&path=b.jpg", { headers: { cookie: "gather_m=good" } });
    expect(res.status).toBe(502);
    upstream = createServer();
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  });
});
