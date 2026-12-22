import { X509Certificate } from "node:crypto";
import type { IncomingHttpHeaders, ServerResponse } from "node:http";
import * as http2 from "node:http2";
import { get as httpsGet } from "node:https";
import { connect as netConnect } from "node:net";
import type { Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { classifyRoute, MAX_CONNECTIONS_PER_PEER, readSessionCookie, safePathname, startGateway } from "@/server/mobile/gateway";
import type { GatewayHandle } from "@/server/mobile/gateway";
import { generateLeafCert, generateRootCa, spkiPin } from "@/server/mobile/tls";
import { listen } from "@/test/kit";

describe("safePathname", () => {
  it.each([
    ["/m", "/m"],
    ["/m/pair?x=1", "/m/pair"],
    ["/api/media?account=a&path=b%2Fc.jpg", "/api/media"],
    ["/m/%E6%97%A5%E6%9C%AC", "/m/%E6%97%A5%E6%9C%AC"],
  ])("accepts %s", (raw, expected) => {
    expect(safePathname(raw)).toBe(expected);
  });

  it.each(["", "m", "//evil.example/m", "/m/../settings", "/m/%2e%2e/settings", "/m/%2E%2E/settings", "/m/a%2Fb", "/m/a%5Cb",
    "/m/a\\b", "/m/%00", "/m/%zz", "/m/./x"])("rejects %j", (raw) => {
    expect(safePathname(raw)).toBeNull();
  });
});

/** Every route the gateway knows, by what `classifyRoute` answers. Anything a phone must not reach is "blocked". */
const ROUTES: Record<string, string[]> = {
  session: ["HEAD /api/media?account=a&path=b.jpg", "POST /api/media/zip"],
  history: ["GET /m/api/history", "HEAD /m/api/history"],
  run: ["GET /m/api/history/2026-01-01-abc"],
  settings: ["GET /m/api/settings"],
  storage: ["GET /m/api/storage"],
  account: ["GET /m/api/account?account=alice"],
  "post-info": ["GET /m/api/post?account=alice&path=Image%2F1.jpg", "HEAD /m/api/post"],
  smooth: ["GET /m/api/smooth"],
  "smooth-file": ["GET /m/api/smooth/file?key=abc", "HEAD /m/api/smooth/file"],
  "smooth-info": ["GET /m/api/smooth/info?path=a"],
  "smooth-stream": ["GET /m/api/smooth/stream?path=a"],
  "smooth-make": ["POST /m/api/smooth/make"],
  "smooth-lsfg": ["GET /m/api/smooth/lsfg?bundle=1"],
  duplicates: ["GET /m/api/duplicates", "HEAD /m/api/duplicates"],
  "downloads-status": ["GET /m/api/downloads", "HEAD /m/api/downloads"],
  "downloads-start": ["POST /m/api/downloads"],
  "downloads-stop": ["POST /m/api/downloads/stop"],
  "downloads-hint": ["GET /m/api/downloads/hint?site=x&account=a", "HEAD /m/api/downloads/hint"],
  "favorites-access": ["GET /m/api/favorites"],
  "favorites-set": ["POST /m/api/favorites"],
  access: ["GET /m/api/access"],
  act: ["POST /m/api/act"],
  "phone-accounts": ["GET /m/api/phone/accounts"],
  "phone-archive": ["GET /m/api/phone/archive?account=alice"],
  "phone-lease": ["POST /m/api/phone/lease"],
  "phone-run": ["POST /m/api/phone/run"],
  "phone-file": ["POST /m/api/phone/file?account=alice&path=Image%2F1.jpg"],
  "drive-access": ["POST /m/api/drive/access"],
  "offline-index": ["GET /m/api/offline/index", "HEAD /m/api/offline/index", "GET /m/api/offline/index?since=abc"],
  "offline-plan": ["GET /m/api/offline/plan", "HEAD /m/api/offline/plan", "GET /m/api/offline/plan?since=4&epoch=abc"],
  "offline-thumb": ["GET /m/api/offline/thumb?account=a&path=Image%2F1.jpg", "HEAD /m/api/offline/thumb?account=a&path=Image%2F1.jpg"],
  "media-copy": ["GET /m/api/media/copy?account=a&path=1.jpg&v=1&quality=compact", "HEAD /m/api/media/copy?account=a&path=1.jpg&v=1&quality=compact"],
  "offline-file": ["GET /m/api/offline/file?account=a&path=Image%2F1.jpg&v=1", "HEAD /m/api/offline/file?account=a&path=Image%2F1.jpg&v=1"],
  "pair-page": ["GET /m/pair"],
  pair: ["POST /m/api/pair"],
  logout: ["POST /m/api/logout"],
  blocked: [
    // No pages, and nothing of the desktop app's.
    "GET /api/media/poster?account=a&path=b.mp4", "GET /api/media/other", "GET /api/media/zip", "POST /api/media/dims", "PUT /api/media/zip",
    "GET /m/ca.crt", "GET /m", "GET /m/acct", "GET /m/history", "GET /m/settings", "GET /m/offline", "GET /m/sw.js", "GET /manifest.webmanifest",
    "GET /_next/static/chunks/app.js", "GET /_next/image?url=%2Fx", "GET /_next/data/x.json", "GET /mobile", "GET /welcome",
    "GET /", "GET /library", "GET /library/someone", "GET /history", "GET /settings", "GET /settings?tab=drive",
    "POST /settings?tab=drive", "GET /m/api/drive", "POST /m/api/drive", "GET /m/api/drive/access", "GET /api/runs", "GET /api/runs/abc/events",
    "GET /api/open-folder", "GET /api/health", "GET /api/smooth/library", "GET /api/smooth/file?key=abc",
    // Writes on the media and page routes, including a Server Action call on a mobile page.
    ...["POST", "PUT", "PATCH", "DELETE", "OPTIONS"].flatMap((method) => [`${method} /api/media`, `${method} /m`, `${method} /m/acct`]),
    "POST /m/acct/Image",
    // Read-only endpoints take no writes.
    ...["history", "history/abc", "settings", "account", "post"].flatMap((path) => [`POST /m/api/${path}`, `DELETE /m/api/${path}`]),
    "GET /m/api/history/a/b", "GET /m/api/history/%2e%2e", "POST /m/api/smooth", "DELETE /m/api/smooth", "POST /m/api/smooth/file",
    "DELETE /m/api/smooth/file", "GET /m/api/smooth/make", "POST /m/api/smooth/stream", "POST /m/api/smooth/lsfg",
    "POST /m/api/access", "GET /m/api/act", "POST /m/api/act/../downloads", "DELETE /m/api/favorites", "POST /m/api/favorites/all",
    "DELETE /m/api/downloads", "PUT /m/api/downloads", "GET /m/api/pair", "GET /m/api/downloads/stop", "POST /m/api/downloads/hint",
    "GET /m/api/other", "POST /m/api/offline/index", "POST /m/api/offline/plan", "DELETE /m/api/offline/plan",
    "POST /m/api/offline/thumb", "POST /m/api/offline/file", "POST /m/api/media/copy", "DELETE /m/api/offline/file", "DELETE /m/api/offline/index",
    "GET /m/api/offline/unknown", "POST /m/api/phone/accounts", "GET /m/api/phone/file", "GET /m/api/phone", "DELETE /m/api/phone/file",
  ],
};

describe("classifyRoute", () => {
  it.each(Object.entries(ROUTES))("answers %s", (expected, requests) => {
    for (const request of requests) {
      const [method, url] = request.split(" ") as [string, string];
      expect(classifyRoute(method, url), request).toBe(expected);
    }
  });
});

describe("readSessionCookie", () => {
  it.each([
    ["a=1; gather_m=abc123; b=2", "abc123"],
    [undefined, null],
    ["a=1", null],
    ["gather_m=", null],
    ["xgather_m=abc", null],
  ])("reads %s", (header, expected) => {
    expect(readSessionCookie(header)).toBe(expected);
  });
});

const PAIR_PAGE = "Open the grabberX app on this phone and scan the code from there.";
const COOKIE = { cookie: "gather_m=good" };
const VIDEO = Buffer.from("0123456789".repeat(10));
const PAIR_REQUEST = "GET /m/pair HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n";

type GatewayOptions = Parameters<typeof startGateway>[0];
type Options = Omit<GatewayOptions, "port" | "host" | "upstreamPort" | "authorize"> & Partial<Pick<GatewayOptions, "authorize">>;

function answerJson(res: ServerResponse) {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ ok: true }));
}

/** Everything the socket receives until the other side ends it. */
function received(sock: Socket): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    sock.on("data", (chunk: Buffer) => chunks.push(chunk));
    sock.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    sock.on("error", reject);
  });
}

describe("the running gateway", () => {
  let upstream: Awaited<ReturnType<typeof listen>>;
  let gateway: GatewayHandle;
  let opened: GatewayHandle[] = [];
  let seen: { url?: string; method?: string; headers: IncomingHttpHeaders }[];

  /** A gateway in front of the fake app, for which "good" is the one session. Closed after the test. */
  async function open(options: Options = {}): Promise<GatewayHandle> {
    const handle = await startGateway({
      port: 0,
      host: "127.0.0.1",
      upstreamPort: upstream.port,
      authorize: (token) => token === "good",
      ...options,
    });
    opened.push(handle);
    return handle;
  }

  beforeEach(async () => {
    seen = [];
    upstream = await listen((req, res) => {
      seen.push({ url: req.url, method: req.method, headers: req.headers });
      if (!req.url?.startsWith("/api/media")) {
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<p>page</p>");
      } else if (req.headers.range === "bytes=10-19") {
        res.writeHead(206, { "content-type": "video/mp4", "content-range": "bytes 10-19/100", "set-cookie": "leak=1" });
        res.end(VIDEO.subarray(10, 20));
      } else {
        res.writeHead(200, { "content-type": "video/mp4", "content-length": String(VIDEO.length) });
        res.end(VIDEO);
      }
    });
    gateway = await open();
  });

  afterEach(async () => {
    await Promise.all(opened.map((handle) => handle.close()));
    opened = [];
    await upstream.close();
  });

  const urlOf = (handle: GatewayHandle, path: string) => `http://127.0.0.1:${handle.port}${path}`;
  const get = (path: string, init?: RequestInit) => fetch(urlOf(gateway, path), init);
  const post = (handle: GatewayHandle, path: string, headers: Record<string, string> = {}) =>
    fetch(urlOf(handle, path), { method: "POST", body: "{}", headers: { "content-type": "application/json", ...headers } });

  it.each([
    ["no cookie", {}],
    ["a wrong cookie", { cookie: "gather_m=bad" }],
  ])("refuses a session route with %s and never reaches the app", async (_name, headers) => {
    expect((await get("/api/media?account=a&path=b.mp4", { headers })).status).toBe(401);
    expect(seen).toHaveLength(0);
  });

  it("answers 404 for desktop routes and writes, even with a valid session", async () => {
    for (const path of ["/", "/settings", "/library", "/api/runs", "/api/sync?scope=library", "/api/open-folder", "/m/../settings"]) {
      expect((await get(path, { headers: COOKIE })).status, path).toBe(404);
    }
    for (const path of ["/api/media", "/m", "/m/acct", "/api/media/poster"]) {
      expect((await get(path, { method: "POST", body: "x", headers: COOKIE })).status, path).toBe(404);
    }
    expect(seen).toHaveLength(0);
  });

  it("forwards the zip request for a paired phone, and only from its own page", async () => {
    const zip = (headers: Record<string, string>) =>
      get("/api/media/zip", { method: "POST", body: new URLSearchParams({ account: "a", path: "Image", name: "x.png" }), headers });
    expect((await zip({})).status).toBe(401);
    expect((await zip({ ...COOKIE, origin: "http://evil.example" })).status).toBe(403);
    expect(seen).toHaveLength(0);

    const ok = await zip({ ...COOKIE, origin: urlOf(gateway, "") });
    expect(ok.status).toBe(200);
    await ok.arrayBuffer();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.method).toBe("POST");
    expect([seen[0]!.headers.origin, seen[0]!.headers.cookie]).toEqual([undefined, undefined]);
  });

  it("answers 503, never 401, while it can't tell which phones are paired", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const unsure = await open({
      authorize: () => {
        throw new Error("devices.json is locked");
      },
    });
    expect((await fetch(urlOf(unsure, "/api/media?account=a&path=b.mp4"), { headers: COOKIE })).status).toBe(503);
    vi.restoreAllMocks();
  });

  it("adds the app's own key to what it passes on, and never one a phone sent", async () => {
    const keyed = await open({ upstreamKey: "the-key" });
    const headers = { ...COOKIE, "x-gather-local": "from-the-phone" };
    await (await fetch(urlOf(keyed, "/api/media?account=a&path=b.mp4"), { headers })).arrayBuffer();
    await (await get("/api/media?account=a&path=b.mp4", { headers })).arrayBuffer();
    expect(seen.map((entry) => entry.headers["x-gather-local"])).toEqual(["the-key", undefined]);
  });

  it("refuses an oversized zip request", async () => {
    const big = { method: "POST", body: "x".repeat(2 * 1024 * 1024), headers: { "content-type": "text/plain", ...COOKIE } };
    const res = await get("/api/media/zip", big).catch(() => null);
    expect(res === null || res.status === 413).toBe(true);
    expect(seen.filter((entry) => entry.method === "POST")).toHaveLength(0);
  });

  const OFFLINE = ["index", "plan", "thumb?account=a&path=1.jpg", "file?account=a&path=1.jpg"].map((path) => `/m/api/offline/${path}`);

  it("answers 404 for the pair, download, and offline routes while hooks are not wired", async () => {
    expect((await post(gateway, "/m/api/pair")).status).toBe(404);
    for (const path of ["/m/api/downloads", "/m/api/downloads/stop"]) expect((await post(gateway, path, COOKIE)).status, path).toBe(404);
    for (const path of ["/m/api/downloads", ...OFFLINE]) expect((await get(path, { headers: COOKIE })).status, path).toBe(404);
  });

  it("requires a valid session on offline index, plan, thumb, and file hooks", async () => {
    let hits = 0;
    const hook = (_req: unknown, res: ServerResponse) => {
      hits += 1;
      answerJson(res);
    };
    const offline = await open({ onOfflineIndex: hook, onOfflinePlan: hook, onOfflineThumb: hook, onOfflineFile: hook });
    for (const path of OFFLINE) expect((await fetch(urlOf(offline, path))).status, path).toBe(401);
    expect(hits).toBe(0);
    for (const path of OFFLINE) expect((await fetch(urlOf(offline, path), { headers: COOKIE })).status, path).toBe(200);
    expect(hits).toBe(OFFLINE.length);
  });

  it("enforces session, Origin, and canDownload on remote download hooks without leaking to upstream", async () => {
    let allowed = false;
    const calls = { status: 0, start: 0, stop: 0 };
    const hook = (name: keyof typeof calls) => (_req: unknown, res: ServerResponse) => {
      calls[name] += 1;
      answerJson(res);
    };
    const dl = await open({
      canDownload: () => allowed,
      onDownloadsStatus: hook("status"),
      onDownloadStart: hook("start"),
      onDownloadStop: hook("stop"),
    });
    const origin = urlOf(dl, "");

    // Media requires a valid session and strips cookie/origin when proxied.
    expect((await fetch(urlOf(dl, "/api/media?account=a&path=b.jpg"))).status).toBe(401);
    const media = await fetch(urlOf(dl, "/api/media?account=a&path=b.jpg"), { headers: { ...COOKIE, origin } });
    expect(media.status).toBe(200);
    await media.arrayBuffer();
    expect([seen.at(-1)?.headers.cookie, seen.at(-1)?.headers.origin]).toEqual([undefined, undefined]);

    // Status GET: session-only, does not require canDownload.
    expect((await fetch(urlOf(dl, "/m/api/downloads"))).status).toBe(401);
    expect((await fetch(urlOf(dl, "/m/api/downloads"), { headers: COOKIE })).status).toBe(200);
    expect(calls.status).toBe(1);

    // Writes: bad Origin -> 403, missing session -> 401, canDownload false -> 403.
    expect((await post(dl, "/m/api/downloads", { ...COOKIE, origin: "http://evil.example" })).status).toBe(403);
    expect((await post(dl, "/m/api/downloads")).status).toBe(401);
    expect((await post(dl, "/m/api/downloads", COOKIE)).status).toBe(403);
    expect((await post(dl, "/m/api/downloads/stop", COOKIE)).status).toBe(403);
    expect(calls).toMatchObject({ start: 0, stop: 0 });

    // With canDownload true and matching Origin -> succeeds.
    allowed = true;
    expect((await post(dl, "/m/api/downloads", { ...COOKIE, origin })).status).toBe(200);
    expect((await post(dl, "/m/api/downloads/stop", { ...COOKIE, origin })).status).toBe(200);
    expect(calls).toMatchObject({ start: 1, stop: 1 });
  });

  it("forwards media for a paired phone with Range intact, without the cookie or a forwarded host", async () => {
    const res = await get("/api/media?account=a&path=b.mp4", {
      headers: { ...COOKIE, range: "bytes=10-19", "x-forwarded-for": "1.2.3.4", "x-gather-admin": "1" },
    });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 10-19/100");
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe("0123456789");
    expect(seen).toHaveLength(1);
    const { cookie, host, range, ...headers } = seen[0]!.headers;
    expect(cookie).toBeUndefined();
    expect([headers["x-forwarded-for"], headers["x-gather-admin"]]).toEqual([undefined, undefined]);
    expect(host).toMatch(/^127\.0\.0\.1:\d+$/);
    expect(range).toBe("bytes=10-19");
    // Security headers go on, and the app's set-cookie comes off.
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("same-origin");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });

  it("tells a browser that followed the pairing link to use the app, without reaching the app", async () => {
    const res = await get("/m/pair");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain(PAIR_PAGE);
    expect(seen).toHaveLength(0);
  });

  it("reports a 502 when the app is down", async () => {
    await upstream.close();
    expect((await get("/api/media?account=a&path=b.jpg", { headers: COOKIE })).status).toBe(502);
  });

  describe("over TLS", () => {
    const ca = generateRootCa();
    const tlsOf = (hosts: string[]) => {
      const leaf = generateLeafCert(ca, hosts);
      return { key: leaf.keyPem, cert: leaf.certPem + ca.certPem };
    };
    const connect = (port: number, onConnect?: () => void) =>
      tlsConnect({ host: "127.0.0.1", port, ca: ca.certPem, rejectUnauthorized: true }, onConnect);
    /** Requests the pairing page over TLS, and reads the certificate's names. */
    async function securePair(port: number) {
      let san = "";
      const sock = connect(port, () => {
        san = sock.getPeerCertificate().subjectaltname ?? "";
        sock.write(PAIR_REQUEST);
      });
      const text = await received(sock);
      return { text, san, authorized: sock.authorized };
    }

    it("serves both HTTP and HTTPS on the same port, and tells the session check which one a request came over", async () => {
      const asked: boolean[] = [];
      const { port } = await open({
        tls: tlsOf(["127.0.0.1"]),
        authorize: (token, _ip, secure) => {
          asked.push(secure);
          return token === "good";
        },
      });

      const https = await new Promise<{ status: number; text: string }>((resolve, reject) => {
        const options = { host: "127.0.0.1", port, path: "/api/media?account=a&path=b.mp4", headers: COOKIE, ca: ca.certPem };
        httpsGet({ ...options, rejectUnauthorized: true }, (res) => {
          void received(res as unknown as Socket).then((text) => resolve({ status: res.statusCode ?? 0, text }));
        }).on("error", reject);
      });
      expect(https).toEqual({ status: 200, text: VIDEO.toString() });
      const secure = await securePair(port);
      expect([secure.authorized, secure.text.split("\r\n", 1)[0]]).toEqual([true, "HTTP/1.1 200 OK"]);
      const plain = await fetch(`http://127.0.0.1:${port}/m/pair`);
      expect([plain.status, (await plain.text()).includes(PAIR_PAGE)]).toEqual([200, true]);
      await (await fetch(`http://127.0.0.1:${port}/api/media?account=a&path=b.mp4`, { headers: COOKIE })).arrayBuffer();
      expect(asked).toEqual([true, false]);
    });

    it("sends the root after the leaf, with the key the pairing code pins", async () => {
      const { port } = await open({ tls: tlsOf(["127.0.0.1"]) });
      const root = await new Promise<Buffer>((resolve, reject) => {
        const sock = connect(port, () => {
          resolve(sock.getPeerCertificate(true).issuerCertificate.raw);
          sock.destroy();
        });
        sock.on("error", reject);
      });
      expect(spkiPin(new X509Certificate(root).toString())).toBe(spkiPin(ca.certPem));
    });

    it("handles fragmented first bytes, refreshes leaf SANs via ensureHost, and releases peer slots after TLS errors", async () => {
      const hosts = new Set<string>();
      const tlsGateway = await open({
        tls: {
          ...tlsOf([]),
          ensureHost: (localIp) => (hosts.has(localIp) ? null : tlsOf([...hosts.add(localIp)])),
        },
      });
      const { port } = tlsGateway;

      // Split HTTP request at byte 1 across pauseOnConnect + unshift.
      const split = netConnect(port, "127.0.0.1", () => {
        split.write(PAIR_REQUEST.slice(0, 1));
        setTimeout(() => split.write(PAIR_REQUEST.slice(1)), 20);
      });
      const answer = await received(split);
      expect(answer).toContain("HTTP/1.1 200 OK");
      expect(answer).toContain(PAIR_PAGE);

      // Repeated failed TLS handshakes (> MAX_CONNECTIONS_PER_PEER) and early closes must not leak perPeer slots.
      const closed = (sock: Socket) =>
        new Promise<void>((resolve) => {
          sock.on("error", () => resolve());
          sock.on("close", () => resolve());
        });
      for (let i = 0; i < MAX_CONNECTIONS_PER_PEER + 6; i++) {
        const bad = tlsConnect({ host: "127.0.0.1", port, rejectUnauthorized: true }, () => bad.destroy());
        await closed(bad);
      }
      for (let i = 0; i < MAX_CONNECTIONS_PER_PEER + 6; i++) {
        const empty = netConnect(port, "127.0.0.1", () => empty.end());
        await closed(empty);
      }

      const after = await securePair(port);
      expect(after.authorized).toBe(true);
      expect(after.text).toContain(PAIR_PAGE);
      expect(hosts).toContain("127.0.0.1");
      expect(after.san).toContain("IP Address:127.0.0.1");

      tlsGateway.setTlsContext?.(tlsOf(["100.64.9.9"]));
      expect((await securePair(port)).san).toContain("IP Address:100.64.9.9");
    });

    it("negotiates HTTP/2 (h2), multiplexes concurrent streams, and enforces :authority same-origin POST", async () => {
      const { port } = await open({
        canFavorite: () => true,
        onFavoritesSet: (_req, res) => answerJson(res as ServerResponse),
        tls: tlsOf(["127.0.0.1"]),
      });
      const client = http2.connect(`https://127.0.0.1:${port}`, { ca: ca.certPem, rejectUnauthorized: true });
      try {
        const request = (headers: Record<string, string>, body?: string) =>
          new Promise<{ status: number; body: string }>((resolve, reject) => {
            const stream = client.request({ ...headers, ...COOKIE });
            let status = 0;
            stream.on("response", (response) => {
              status = Number(response[":status"] ?? 0);
            });
            void received(stream as unknown as Socket).then((text) => resolve({ status, body: text }), reject);
            stream.end(body);
          });

        // Multiplex 12 concurrent requests over a single HTTP/2 connection.
        const batch = await Promise.all(
          Array.from({ length: 12 }, (_, i) => request({ ":method": "GET", ":path": `/api/media?account=a&path=${i}.jpg` })),
        );
        expect(batch.every((r) => r.status === 200 && r.body === VIDEO.toString())).toBe(true);
        // Same-origin POST checks `:authority` under HTTP/2.
        const favorite = (origin: string) => request({ ":method": "POST", ":path": "/m/api/favorites", origin }, "{}");
        expect((await favorite(`https://127.0.0.1:${port}`)).status).toBe(200);
        expect((await favorite("https://evil.example")).status).toBe(403);
      } finally {
        client.close();
      }
    });
  });
});
