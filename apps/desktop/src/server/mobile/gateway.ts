import "server-only";
import { Agent, createServer as createHttpServer, request as httpRequest } from "node:http";
import type { IncomingMessage, Server as HttpServer, ServerResponse } from "node:http";
import { createSecureServer as createHttp2SecureServer } from "node:http2";
import type { Http2SecureServer, ServerHttp2Session } from "node:http2";
import { createServer as createNetServer } from "node:net";
import type { Server, Socket } from "node:net";
import type { TLSSocket } from "node:tls";
import { isPrivatePeer, normalizeAddress } from "@/server/mobile/network";

export const SESSION_COOKIE = "gather_m";

export type RouteClass =
  | "pair"
  | "pair-page"
  | "logout"
  | "history"
  | "run"
  | "settings"
  | "account"
  | "downloads-status"
  | "downloads-hint"
  | "downloads-start"
  | "downloads-stop"
  | "favorites-access"
  | "favorites-set"
  | "access"
  | "act"
  | "offline-index"
  | "offline-plan"
  | "offline-thumb"
  | "offline-file"
  | "smooth"
  | "smooth-file"
  | "smooth-info"
  | "smooth-stream"
  | "smooth-make"
  | "smooth-lsfg"
  | "ca"
  | "session"
  | "blocked";

const READ_ROUTES: Record<string, RouteClass> = {
  "/m/pair": "pair-page",
  "/m/ca.crt": "ca",
  "/m/api/downloads": "downloads-status",
  "/m/api/downloads/hint": "downloads-hint",
  "/m/api/favorites": "favorites-access",
  "/m/api/access": "access",
  "/m/api/history": "history",
  "/m/api/settings": "settings",
  "/m/api/account": "account",
  "/m/api/offline/index": "offline-index",
  "/m/api/offline/plan": "offline-plan",
  "/m/api/offline/thumb": "offline-thumb",
  "/m/api/offline/file": "offline-file",
  "/m/api/smooth": "smooth",
  "/m/api/smooth/file": "smooth-file",
  "/m/api/smooth/info": "smooth-info",
  "/m/api/smooth/stream": "smooth-stream",
  "/m/api/smooth/lsfg": "smooth-lsfg",
  "/api/media": "session",
};

/**
 * Decodes each path segment and rejects anything that could climb out of the allowlist ("..", encoded slashes,
 * backslashes, NUL). Returns null for a path that must be treated as blocked.
 */
export function safePathname(rawUrl: string | undefined): string | null {
  if (!rawUrl || !rawUrl.startsWith("/") || rawUrl.startsWith("//")) return null;
  const path = rawUrl.split(/[?#]/, 1)[0]!;
  for (const segment of path.split("/")) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return null;
    }
    if (decoded === "." || decoded === ".." || /[\\/\0]/.test(decoded)) return null;
  }
  return path;
}

export function classifyRoute(method: string | undefined, rawUrl: string | undefined): RouteClass {
  const path = safePathname(rawUrl);
  if (path === null) return "blocked";
  const verb = (method ?? "").toUpperCase();
  if (verb === "POST") {
    if (path === "/m/api/pair") return "pair";
    if (path === "/m/api/logout") return "logout";
    if (path === "/m/api/downloads") return "downloads-start";
    if (path === "/m/api/downloads/stop") return "downloads-stop";
    if (path === "/m/api/favorites") return "favorites-set";
    // Every other change a phone may ask for; the hook checks the action against the phone's switches.
    if (path === "/m/api/act") return "act";
    // Adds a smoothed copy to the PC's cache for the phone to play, and changes nothing in the library.
    if (path === "/m/api/smooth/make") return "smooth-make";
    // The one read-only POST: the file names to put in a zip. It writes nothing on the PC.
    if (path === "/api/media/zip") return "session";
    return "blocked";
  }
  if (verb !== "GET" && verb !== "HEAD") return "blocked";
  if (Object.hasOwn(READ_ROUTES, path)) return READ_ROUTES[path]!;
  return /^\/m\/api\/history\/[^/]+$/.test(path) ? "run" : "blocked";
}

/** A browser that sends an Origin on a POST must send the one that matches the address it is talking to. */
export function isSameOriginPost(headers: IncomingMessage["headers"]): boolean {
  const origin = headers.origin;
  if (origin === undefined) return true;
  // HTTP/2 carries the target host in `:authority` instead of `host`.
  const authority = headers[":authority"];
  const host = headers.host ?? (Array.isArray(authority) ? authority[0] : authority);
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function readSessionCookie(header: string | string[] | undefined): string | null {
  if (!header) return null;
  const joined = Array.isArray(header) ? header.join("; ") : header;
  for (const part of joined.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === SESSION_COOKIE) return part.slice(eq + 1).trim() || null;
  }
  return null;
}

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

// A phone must not be able to talk to the app as if it were the desktop window, so nothing that identifies
// the original client or carries the session crosses over.
function upstreamHeaders(incoming: IncomingMessage, upstreamPort: number): Record<string, string | string[]> {
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (value === undefined || name.startsWith(":") || HOP_BY_HOP.has(name)) continue;
    if (name === "host" || name === "cookie" || name === "origin" || name === "referer") continue;
    if (name.startsWith("x-gather-") || name.startsWith("x-forwarded-") || name === "forwarded") continue;
    headers[name] = value;
  }
  headers.host = `127.0.0.1:${upstreamPort}`;
  return headers;
}

const CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'";

export function securityHeaders(): Record<string, string> {
  return {
    "x-content-type-options": "nosniff",
    "referrer-policy": "same-origin",
    "content-security-policy": CSP,
  };
}

function reply(res: ServerResponse, status: number, body: string): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, {
    ...securityHeaders(),
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(body);
}

function replyJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, {
    ...securityHeaders(),
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
}

export interface GatewayTlsOptions {
  key: string;
  cert: string;
  caCertDer?: Buffer;
  ensureHost?: (localAddress: string) => { key: string; cert: string } | null;
}

export interface GatewayHooks {
  /** True when the cookie value names a live paired phone. */
  authorize(sessionToken: string | null, peerIp: string): boolean;
  /** True when the paired phone is opted into starting and stopping remote downloads on the PC. */
  canDownload?(sessionToken: string | null): boolean;
  /** True when the paired phone is opted into changing favorites. */
  canFavorite?(sessionToken: string | null): boolean;
  /** Handles `GET /m/api/favorites`: whether this phone may change favorites. */
  onFavoritesAccess?(req: IncomingMessage, res: ServerResponse): void;
  onFavoritesSet?(req: IncomingMessage, res: ServerResponse): void;
  /** Handles `GET /m/api/access`: every switch this phone has, so its screens offer only what it may do. */
  onAccess?(req: IncomingMessage, res: ServerResponse): void;
  /** Handles `POST /m/api/act`: one change from `phoneActionSchema`, checked against the phone's switches. */
  onAct?(req: IncomingMessage, res: ServerResponse): void;
  /** Handles `POST /m/api/pair`. Absent means pairing is not available and the route answers 404. */
  onPair?(req: IncomingMessage, res: ServerResponse): void;
  onLogout?(req: IncomingMessage, res: ServerResponse): void;
  onDownloadsStatus?(req: IncomingMessage, res: ServerResponse): void;
  /** `GET /m/api/history`: the newest runs. */
  onHistory?(req: IncomingMessage, res: ServerResponse): void;
  /** `GET /m/api/history/<id>`: one run with its settings and log. */
  onRun?(req: IncomingMessage, res: ServerResponse): void;
  /** `GET /m/api/settings`: the settings a phone may see. */
  onSettings?(req: IncomingMessage, res: ServerResponse): void;
  /** `GET /m/api/account?account=`: what the PC knows about one account that its files don't say; all of them without one. */
  onAccount?(req: IncomingMessage, res: ServerResponse): void;
  /** Read-only: what the desktop Run form says about an account (new, already in the library, reserved). */
  onDownloadHint?(req: IncomingMessage, res: ServerResponse): void;
  onDownloadStart?(req: IncomingMessage, res: ServerResponse): void;
  onDownloadStop?(req: IncomingMessage, res: ServerResponse): void;
  onOfflineIndex?(req: IncomingMessage, res: ServerResponse): void;
  onOfflinePlan?(req: IncomingMessage, res: ServerResponse): void;
  onOfflineThumb?(req: IncomingMessage, res: ServerResponse): void;
  onOfflineFile?(req: IncomingMessage, res: ServerResponse): void;
  /** `GET /m/api/smooth`: the smoothed videos the PC keeps and the ones it is making. */
  onSmooth?(req: IncomingMessage, res: ServerResponse): void;
  /** `GET /m/api/smooth/file?key=`: one saved smoothed video, in ranges. */
  onSmoothFile?(req: IncomingMessage, res: ServerResponse): void;
  /** `GET /m/api/smooth/info`: what the PC would do to smooth one video for this phone. */
  onSmoothInfo?(req: IncomingMessage, res: ServerResponse): void;
  /** `GET /m/api/smooth/stream`: the smoothed video from `start` on, made while the phone reads it. */
  onSmoothStream?(req: IncomingMessage, res: ServerResponse): void;
  /** `POST /m/api/smooth/make`: processes a video whole, for the methods that can't stream. */
  onSmoothMake?(req: IncomingMessage, res: ServerResponse): void;
  /** `GET /m/api/smooth/lsfg`: the user's own LSFG shaders, translated for the phone. */
  onSmoothLsfg?(req: IncomingMessage, res: ServerResponse): void;
  /** Handles `GET`/`HEAD /api/media` without going through the app. Absent, the request is passed on to it. */
  onMedia?(req: IncomingMessage, res: ServerResponse): void;
  /** Optional DER-encoded local Root CA certificate served at `GET /m/ca.crt` so Android can trust LAN HTTPS. */
  caCertDer?: Buffer;
}

export interface GatewayOptions extends GatewayHooks {
  upstreamPort: number;
  tls?: GatewayTlsOptions;
}

const MAX_POST_BYTES = 1024 * 1024;

// Loopback connections to the app are reused. An idle one is dropped before the app's own 5 s limit, so a
// request never lands on a socket that is being closed.
const upstreamAgent = new Agent({ keepAlive: true, maxSockets: 64, timeout: 4000 });

function proxy(req: IncomingMessage, res: ServerResponse, upstreamPort: number): void {
  if (req.method === "POST" && Number(req.headers["content-length"] ?? 0) > MAX_POST_BYTES) {
    return reply(res, 413, "That request was too large.\n");
  }
  const upstream = httpRequest(
    {
      host: "127.0.0.1",
      port: upstreamPort,
      method: req.method,
      path: req.url,
      headers: upstreamHeaders(req, upstreamPort),
      agent: upstreamAgent,
    },
    (upstreamRes) => {
      const headers: Record<string, string | string[]> = {};
      for (const [name, value] of Object.entries(upstreamRes.headers)) {
        if (value === undefined || HOP_BY_HOP.has(name)) continue;
        headers[name] = value;
      }
      // The app never sets a cookie a phone should keep.
      delete headers["set-cookie"];
      Object.assign(headers, securityHeaders());
      res.writeHead(upstreamRes.statusCode ?? 502, headers);
      upstreamRes.pipe(res);
      upstreamRes.on("error", () => res.destroy());
    },
  );
  upstream.on("error", () => reply(res, 502, "The gallery server is not answering.\n"));
  // A phone that goes away mid-video must not leave a file stream open on the PC.
  res.on("close", () => upstream.destroy());
  let received = 0;
  req.on("data", (chunk: Buffer) => {
    received += chunk.length;
    if (req.method === "POST" && received > MAX_POST_BYTES) {
      upstream.destroy();
      reply(res, 413, "That request was too large.\n");
      req.destroy();
    }
  });
  req.pipe(upstream);
}

export function peerOf(req: IncomingMessage): string {
  return normalizeAddress(req.socket?.remoteAddress ?? "");
}

function serveCaCert(req: IncomingMessage, res: ServerResponse, caCertDer: Buffer | undefined): void {
  if (!caCertDer) return reply(res, 404, "Not found.\n");
  res.writeHead(200, {
    ...securityHeaders(),
    "content-type": "application/x-x509-ca-cert",
    "content-disposition": 'attachment; filename="grabberX-root-ca.crt"',
    "content-length": String(caCertDer.length),
    "cache-control": "no-store",
  });
  if ((req.method ?? "GET").toUpperCase() === "HEAD") {
    res.end();
    return;
  }
  res.end(caCertDer);
}

/** The GET routes a hook answers, all behind a session. */
const SESSION_HOOKS = {
  "downloads-status": "onDownloadsStatus",
  "downloads-hint": "onDownloadHint",
  "favorites-access": "onFavoritesAccess",
  access: "onAccess",
  history: "onHistory",
  run: "onRun",
  settings: "onSettings",
  account: "onAccount",
  "offline-index": "onOfflineIndex",
  "offline-plan": "onOfflinePlan",
  "offline-thumb": "onOfflineThumb",
  smooth: "onSmooth",
  "smooth-file": "onSmoothFile",
  "smooth-info": "onSmoothInfo",
  "smooth-stream": "onSmoothStream",
  "offline-file": "onOfflineFile",
  "smooth-lsfg": "onSmoothLsfg",
} as const;

const NOT_PAIRED = "Pair this phone from grabberX on the PC first.";
const WRONG_ORIGIN = "That request didn't come from this page.";

export function createGatewayHandler(options: GatewayOptions) {
  const caCertDer = options.caCertDer ?? options.tls?.caCertDer;
  const authorized = (req: IncomingMessage) => options.authorize(readSessionCookie(req.headers.cookie), peerOf(req));
  const refuse = (res: ServerResponse, status: number, error: string) => replyJson(res, status, { ok: false, error });

  return (req: IncomingMessage, res: ServerResponse): void => {
    const route = classifyRoute(req.method, req.url);
    switch (route) {
      case "blocked":
        return reply(res, 404, "Not found.\n");
      case "ca":
        return serveCaCert(req, res, caCertDer);
      // Only reached by a phone whose camera opened the pairing code in a browser; the app reads the link itself.
      case "pair-page":
        return reply(res, 200, "Open the grabberX app on this phone and scan the code from there.\n");
      case "pair":
        return options.onPair ? options.onPair(req, res) : reply(res, 404, "Not found.\n");
      case "logout":
        return options.onLogout ? options.onLogout(req, res) : reply(res, 404, "Not found.\n");
      case "downloads-start":
      case "downloads-stop":
      case "favorites-set":
      case "act":
      case "smooth-make": {
        const handler = {
          "downloads-start": options.onDownloadStart,
          "downloads-stop": options.onDownloadStop,
          "favorites-set": options.onFavoritesSet,
          act: options.onAct,
          "smooth-make": options.onSmoothMake,
        }[route];
        if (!handler) return reply(res, 404, "Not found.\n");
        if (!isSameOriginPost(req.headers)) return refuse(res, 403, WRONG_ORIGIN);
        if (!authorized(req)) return refuse(res, 401, NOT_PAIRED);
        const token = readSessionCookie(req.headers.cookie);
        if (route === "favorites-set" && !options.canFavorite?.(token)) {
          return refuse(res, 403, "Favorites are read-only on this phone. Turn on \"Can change favorites\" for it in grabberX on the PC.");
        }
        if ((route === "downloads-start" || route === "downloads-stop") && !options.canDownload?.(token)) {
          return refuse(res, 403, "Downloads are turned off for this phone. Turn on \"Can start downloads\" for this phone in grabberX on the PC.");
        }
        return handler(req, res);
      }
      case "session":
        if (req.method === "POST" && !isSameOriginPost(req.headers)) return reply(res, 403, `${WRONG_ORIGIN}\n`);
        if (!authorized(req)) return reply(res, 401, `${NOT_PAIRED}\n`);
        // The one POST here is the zip, which the app builds; every read is a media file.
        if (req.method !== "POST" && options.onMedia) return options.onMedia(req, res);
        return proxy(req, res, options.upstreamPort);
      default: {
        const handler = options[SESSION_HOOKS[route]];
        if (!handler) return reply(res, 404, "Not found.\n");
        if (!authorized(req)) return refuse(res, 401, NOT_PAIRED);
        return handler(req, res);
      }
    }
  };
}

const MAX_CONNECTIONS_PER_PEER = 64;

export interface GatewayHandle {
  server: Server;
  port: number;
  setTlsContext?(tls: { key: string; cert: string }): void;
  close(): Promise<void>;
}

function configureHttpLimits(httpServer: HttpServer): void {
  httpServer.headersTimeout = 15_000;
  httpServer.requestTimeout = 0; // a long video stream is one request
  httpServer.maxHeadersCount = 64;
}

export function startGateway(options: GatewayOptions & { port: number; host?: string }): Promise<GatewayHandle> {
  const handler = createGatewayHandler(options);
  const httpServer = createHttpServer(handler);
  configureHttpLimits(httpServer);

  // TLS serves HTTP/2 (ALPN `h2`) with automatic HTTP/1.1 fallback (`allowHTTP1: true`) so Android OkHttp
  // multiplexes bursts of thumbnail requests over one TLS socket instead of queueing behind HTTP/1.1's 5-socket cap.
  const activeSessions = new Set<ServerHttp2Session>();
  const httpsServer: Http2SecureServer | null = options.tls
    ? createHttp2SecureServer(
        {
          key: options.tls.key,
          cert: options.tls.cert,
          allowHTTP1: true,
          settings: {
            maxConcurrentStreams: 128,
            initialWindowSize: 1024 * 1024,
          },
        },
        (req, res) => handler(req as unknown as IncomingMessage, res as unknown as ServerResponse),
      )
    : null;
  if (httpsServer) {
    httpsServer.on("session", (session: ServerHttp2Session) => {
      activeSessions.add(session);
      session.once("close", () => activeSessions.delete(session));
      session.on("error", () => session.destroy());
    });
    httpsServer.on("tlsClientError", (_err, tlsSocket: TLSSocket) => {
      tlsSocket.destroy();
    });
  }

  const activeSockets = new Set<Socket>();
  const perPeer = new Map<string, number>();

  // If TLS is configured, a net.Server sniffs the first byte on each socket: 0x16 (TLS Handshake) goes to
  // httpsServer and plain ASCII HTTP verbs go to httpServer, so both http:// and https:// work on the same port.
  const server: Server = httpsServer
    ? createNetServer({ pauseOnConnect: true }, (socket: Socket) => {
        if (!acceptSocket(socket)) return;
        const cleanup = () => {
          clearTimeout(sniffTimer);
          socket.removeListener("readable", onReadable);
          socket.removeListener("error", onError);
          socket.removeListener("close", cleanup);
        };
        const onReadable = () => {
          const chunk = socket.read(1) as Buffer | null;
          if (!chunk) return;
          cleanup();
          const firstByte = chunk[0];
          socket.unshift(chunk);
          if (firstByte === 0x16) {
            const localIp = socket.localAddress ? normalizeAddress(socket.localAddress) : "";
            const updated = localIp ? options.tls?.ensureHost?.(localIp) : null;
            if (updated) httpsServer.setSecureContext({ key: updated.key, cert: updated.cert });
            httpsServer.emit("connection", socket);
          } else {
            httpServer.emit("connection", socket);
          }
        };
        const onError = () => {
          cleanup();
          socket.destroy();
        };
        const sniffTimer = setTimeout(() => {
          cleanup();
          socket.destroy();
        }, 10_000);
        sniffTimer.unref();
        socket.on("readable", onReadable);
        socket.on("error", onError);
        socket.once("close", cleanup);
      })
    : httpServer;

  function acceptSocket(socket: Socket): boolean {
    const peer = socket.remoteAddress ? normalizeAddress(socket.remoteAddress) : "";
    if (!isPrivatePeer(peer)) {
      socket.destroy();
      return false;
    }
    const open = (perPeer.get(peer) ?? 0) + 1;
    if (open > MAX_CONNECTIONS_PER_PEER) {
      socket.destroy();
      return false;
    }
    perPeer.set(peer, open);
    activeSockets.add(socket);
    socket.on("close", () => {
      activeSockets.delete(socket);
      const left = (perPeer.get(peer) ?? 1) - 1;
      if (left <= 0) perPeer.delete(peer);
      else perPeer.set(peer, left);
    });
    return true;
  }

  if (!httpsServer) {
    httpServer.on("connection", (socket: Socket) => {
      acceptSocket(socket);
    });
  }

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host ?? "0.0.0.0", () => {
      server.off("error", reject);
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : options.port;
      resolve({
        server,
        port,
        setTlsContext: httpsServer
          ? (tls) => {
              httpsServer.setSecureContext({ key: tls.key, cert: tls.cert });
            }
          : undefined,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
            httpServer.closeAllConnections();
            for (const session of activeSessions) session.destroy();
            for (const sock of activeSockets) sock.destroy();
          }),
      });
    });
  });
}

