import "server-only";
import { Agent, createServer as createHttpServer, request as httpRequest } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createSecureServer as createHttp2SecureServer } from "node:http2";
import type { Http2SecureServer, ServerHttp2Session } from "node:http2";
import { createServer as createNetServer } from "node:net";
import type { Server, Socket } from "node:net";
import type { TLSSocket } from "node:tls";
import { PC_LIMITS_NOW } from "@grabberx/shared/lib/at-once";
import { classifyPeer, isPrivatePeer, normalizeAddress } from "@/server/mobile/network";

export const SESSION_COOKIE = "gather_m";
export const NOT_PAIRED = "Pair this phone from grabberX on the PC first.";
export const WRONG_ORIGIN = "That request didn't come from this page.";
export const FAVORITES_FORBIDDEN = "Favorites are read-only on this phone. Turn on \"Can change favorites\" for it in grabberX on the PC.";
export const DOWNLOAD_FORBIDDEN = "Downloads are turned off for this phone. Turn on \"Can start downloads\" for this phone in grabberX on the PC.";

/** The GET routes a hook answers, all behind a session: route class and hook name by path. */
const READ_HOOKS = {
  "/m/api/downloads": ["downloads-status", "onDownloadsStatus"],
  "/m/api/downloads/hint": ["downloads-hint", "onDownloadHint"],
  "/m/api/favorites": ["favorites-access", "onFavoritesAccess"],
  "/m/api/access": ["access", "onAccess"],
  "/m/api/history": ["history", "onHistory"],
  "/m/api/settings": ["settings", "onSettings"],
  // What the PC stores besides the library: sizes and limits only, no path.
  "/m/api/storage": ["storage", "onStorage"],
  "/m/api/account": ["account", "onAccount"],
  // A file's caption, date and post link from the metadata gallery-dl saved beside it.
  "/m/api/post": ["post-info", "onPostInfo"],
  "/m/api/offline/index": ["offline-index", "onOfflineIndex"],
  "/m/api/offline/plan": ["offline-plan", "onOfflinePlan"],
  "/m/api/offline/thumb": ["offline-thumb", "onOfflineThumb"],
  "/m/api/offline/file": ["offline-file", "onOfflineFile"],
  // One file in a quality picked on the phone, made when asked for. It only adds to the PC's cache of copies.
  "/m/api/media/copy": ["media-copy", "onMediaCopy"],
  // For a phone that downloads by itself: what the PC has, so it fetches nothing twice.
  "/m/api/phone/accounts": ["phone-accounts", "onPhoneAccounts"],
  // What the updates of an account get: posts, stories, highlights, photos, videos.
  "/m/api/takes": ["takes", "onTakes"],
  "/m/api/phone/archive": ["phone-archive", "onPhoneArchive"],
  // The captions of every post, for a phone to search and show away from this PC: which accounts changed, then one at a time.
  "/m/api/phone/captions": ["phone-captions", "onPhoneCaptions"],
  // What every picture looks like, for More like this away from this PC: which accounts changed, then one at a time.
  "/m/api/phone/looks": ["phone-looks", "onPhoneLooks"],
  "/m/api/smooth": ["smooth", "onSmooth"],
  "/m/api/smooth/file": ["smooth-file", "onSmoothFile"],
  "/m/api/smooth/info": ["smooth-info", "onSmoothInfo"],
  "/m/api/smooth/stream": ["smooth-stream", "onSmoothStream"],
  "/m/api/smooth/lsfg": ["smooth-lsfg", "onSmoothLsfg"],
  "/m/api/duplicates": ["duplicates", "onDuplicates"],
  // Posts by the words of their caption, by account and post key.
  "/m/api/search": ["search", "onSearch"],
  // What looks like one file; without one, only how far the PC is with looking.
  "/m/api/similar": ["similar", "onSimilar"],
  // How far Get captions is.
  "/m/api/captions": ["captions", "onCaptions"],
  // Which posts nobody has seen yet, by account and post key.
  "/m/api/new": ["new-posts", "onNewPosts"],
} as const;

/** The POST routes a hook answers. All but pair and logout need the page's own origin and a session. */
const WRITE_HOOKS = {
  "/m/api/downloads": ["downloads-start", "onDownloadStart"],
  "/m/api/downloads/stop": ["downloads-stop", "onDownloadStop"],
  "/m/api/favorites": ["favorites-set", "onFavoritesSet"],
  // Every other change a phone may ask for; the hook checks the action against the phone's switches.
  "/m/api/act": ["act", "onAct"],
  // Adds a smoothed copy to the PC's cache for the phone to play, and changes nothing in the library.
  "/m/api/smooth/make": ["smooth-make", "onSmoothMake"],
  // What such a phone downloaded, and whose turn it is at a site.
  "/m/api/phone/lease": ["phone-lease", "onPhoneLease"],
  "/m/api/phone/run": ["phone-run", "onPhoneRun"],
  "/m/api/phone/file": ["phone-file", "onPhoneFile"],
  // What its downloads noted down of their posts.
  // A change the phone queued while this PC was away (ADR-60). Which switch it needs depends on the change.
  "/m/api/phone/change": ["phone-change", "onPhoneChange"],
  "/m/api/phone/captions": ["phone-captions-add", "onPhoneCaptionsAdd"],
  // One part of a photo or video of the phone's own (ADR-45), with a switch of its own. `/api/library/files` stays the PC's.
  "/m/api/own/file": ["own-file", "onOwnFile"],
  // What the phone needs to read Google Drive without this PC, sealed to its own key. The body is that key.
  "/m/api/drive/access": ["drive-access", "onDriveAccess"],
  "/m/api/pair": ["pair", "onPair"],
  "/m/api/logout": ["logout", "onLogout"],
} as const;

type HookRoute = (typeof READ_HOOKS)[keyof typeof READ_HOOKS] | (typeof WRITE_HOOKS)[keyof typeof WRITE_HOOKS];
export type RouteClass = HookRoute[0] | "run" | "pair-page" | "session" | "blocked";
type Handler = (req: IncomingMessage, res: ServerResponse) => void;

export interface GatewayTlsOptions {
  key: string;
  /** The leaf certificate followed by the root, so a phone sees the root whose key it pinned at pairing. */
  cert: string;
  ensureHost?: (localAddress: string) => { key: string; cert: string } | null;
}

/** One optional handler for each hook route; a route without one answers 404. */
export interface GatewayHooks extends Partial<Record<HookRoute[1] | "onRun", Handler>> {
  /**
   * True when the cookie value names a live paired phone. `secure` says the request came over TLS (or through Tailscale
   * Serve's HTTPS): a phone paired over TLS is never served over plain HTTP, where its token could be read.
   */
  authorize(sessionToken: string | null, peerIp: string, secure: boolean): boolean;
  /** True when the paired phone is opted into starting and stopping remote downloads on the PC. */
  canDownload?(sessionToken: string | null): boolean;
  /** True when the paired phone is opted into changing favorites. */
  canFavorite?(sessionToken: string | null): boolean;
  /** Handles `GET`/`HEAD /api/media` without going through the app. Absent, the request is passed on to it. */
  onMedia?: Handler;
}

export interface GatewayOptions extends GatewayHooks {
  upstreamPort: number;
  /** The app's per-launch key (`GATHER_LOCAL_KEY`), sent with what the gateway passes on so the app lets it in. */
  upstreamKey?: string;
  tls?: GatewayTlsOptions;
}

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

function resolveRoute(method: string | undefined, rawUrl: string | undefined): { route: RouteClass; hook?: HookRoute[1] | "onRun" } {
  const path = safePathname(rawUrl);
  const verb = (method ?? "").toUpperCase();
  const table: Record<string, HookRoute> | null = verb === "POST" ? WRITE_HOOKS : verb === "GET" || verb === "HEAD" ? READ_HOOKS : null;
  if (path === null || table === null) return { route: "blocked" };
  if (Object.hasOwn(table, path)) return { route: table[path]![0], hook: table[path]![1] };
  // The one read-only POST is the zip: the file names to put in it. It writes nothing on the PC.
  if (verb === "POST") return { route: path === "/api/media/zip" ? "session" : "blocked" };
  if (path === "/m/pair") return { route: "pair-page" };
  if (path === "/api/media") return { route: "session" };
  return /^\/m\/api\/history\/[^/]+$/.test(path) ? { route: "run", hook: "onRun" } : { route: "blocked" };
}

export function classifyRoute(method: string | undefined, rawUrl: string | undefined): RouteClass {
  return resolveRoute(method, rawUrl).route;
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
  for (const part of (Array.isArray(header) ? header.join("; ") : header).split(";")) {
    const eq = part.indexOf("=");
    if (eq !== -1 && part.slice(0, eq).trim() === SESSION_COOKIE) return part.slice(eq + 1).trim() || null;
  }
  return null;
}

export function peerOf(req: IncomingMessage): string {
  return normalizeAddress(req.socket?.remoteAddress ?? "");
}

/**
 * Whether the request reached the gateway encrypted: over its own TLS (HTTP/2 here is TLS only), or from Tailscale
 * Serve on this PC, which ends HTTPS and says so. Only a loopback peer is believed about the latter.
 */
export function isSecureRequest(req: IncomingMessage): boolean {
  if (req.httpVersionMajor === 2 || (req.socket as TLSSocket | undefined)?.encrypted === true) return true;
  return classifyPeer(peerOf(req)) === "loopback" && req.headers["x-forwarded-proto"] === "https";
}

export function securityHeaders(): Record<string, string> {
  return {
    "x-content-type-options": "nosniff",
    "referrer-policy": "same-origin",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  };
}

/** A whole answer with the security headers, never cached unless `headers` says so. `headOnly` leaves out the body. */
export function send(
  res: ServerResponse,
  status: number,
  type: string,
  body: string | Buffer,
  headers: Record<string, string | string[]> = {},
  headOnly = false,
): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, { ...securityHeaders(), "content-type": type, "cache-control": "no-store", ...headers });
  res.end(headOnly ? undefined : body);
}

export function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string | string[]> = {}, headOnly = false): void {
  send(res, status, "application/json; charset=utf-8", JSON.stringify(body), headers, headOnly);
}

const reply = (res: ServerResponse, status: number, body: string) => send(res, status, "text/plain; charset=utf-8", body);
const refuse = (res: ServerResponse, status: number, error: string) => sendJson(res, status, { ok: false, error });

const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade"]);
// A phone must not be able to talk to the app as if it were the desktop window, so nothing that identifies
// the original client or carries the session crosses over.
const NOT_FORWARDED = /^(:|host$|cookie$|origin$|referer$|forwarded$|x-gather-|x-forwarded-)/;

/** How long the rest of a refused body may still come in. The phone reads the answer once it has sent it. */
const REST_MS = 5000;

/** Lets the rest of a body nobody wants go by. Ending the connection at once would take the answer with it. */
export function discardRest(req: IncomingMessage): void {
  if (req.complete || req.destroyed) return;
  req.resume();
  const timer = setTimeout(() => {
    if (!req.complete) req.destroy();
  }, REST_MS);
  timer.unref();
  req.once("close", () => clearTimeout(timer));
}

const MAX_POST_BYTES = 1024 * 1024;

/** What a phone may ask for at once: all the files it saves side by side, and what its screens ask for meanwhile. */
const ROOM_AT_ONCE = PC_LIMITS_NOW.transfers + 64;

// Loopback connections to the app are reused. An idle one is dropped before the app's own 5 s limit, so a
// request never lands on a socket that is being closed.
const upstreamAgent = new Agent({ keepAlive: true, maxSockets: ROOM_AT_ONCE, timeout: 4000 });

const LOCAL_KEY_HEADER = "x-gather-local";

function proxy(req: IncomingMessage, res: ServerResponse, upstreamPort: number, upstreamKey?: string): void {
  let refused = false;
  const tooLarge = () => {
    if (refused) return;
    refused = true;
    reply(res, 413, "That request was too large.\n");
    discardRest(req);
  };
  if (req.method === "POST" && Number(req.headers["content-length"] ?? 0) > MAX_POST_BYTES) return tooLarge();
  const forwarded = Object.fromEntries(Object.entries(req.headers).filter(([name]) => !HOP_BY_HOP.has(name) && !NOT_FORWARDED.test(name)));
  const upstream = httpRequest(
    {
      host: "127.0.0.1",
      port: upstreamPort,
      method: req.method,
      path: req.url,
      // The phone's own `x-gather-*` headers were dropped above; this one is the gateway's.
      headers: { ...forwarded, host: `127.0.0.1:${upstreamPort}`, ...(upstreamKey ? { [LOCAL_KEY_HEADER]: upstreamKey } : {}) },
      agent: upstreamAgent,
    },
    (upstreamRes) => {
      const headers = Object.fromEntries(
        Object.entries(upstreamRes.headers).filter(([name, value]) => value !== undefined && !HOP_BY_HOP.has(name)),
      );
      // The app never sets a cookie a phone should keep.
      delete headers["set-cookie"];
      res.writeHead(upstreamRes.statusCode ?? 502, { ...headers, ...securityHeaders() });
      upstreamRes.pipe(res);
      upstreamRes.on("error", () => res.destroy());
    },
  );
  upstream.on("error", () => {
    // Ended here on purpose, once the phone was told why.
    if (!refused) reply(res, 502, "The gallery server is not answering.\n");
  });
  // A phone that goes away mid-video must not leave a file stream open on the PC.
  res.on("close", () => upstream.destroy());
  let received = 0;
  req.on("data", (chunk: Buffer) => {
    received += chunk.length;
    if (refused || req.method !== "POST" || received <= MAX_POST_BYTES) return;
    req.unpipe(upstream);
    tooLarge();
    upstream.destroy();
  });
  req.pipe(upstream);
}

export function createGatewayHandler(options: GatewayOptions) {
  const authorized = (req: IncomingMessage) => options.authorize(readSessionCookie(req.headers.cookie), peerOf(req), isSecureRequest(req));

  const answer = (req: IncomingMessage, res: ServerResponse): void => {
    const { route, hook } = resolveRoute(req.method, req.url);
    const notFound = () => reply(res, 404, "Not found.\n");
    if (route === "blocked") return notFound();
    // Only reached by a phone whose camera opened the pairing code in a browser; the app reads the link itself.
    if (route === "pair-page") return reply(res, 200, "Open the grabberX app on this phone and scan the code from there.\n");
    if (route === "session") {
      if (req.method === "POST" && !isSameOriginPost(req.headers)) return reply(res, 403, `${WRONG_ORIGIN}\n`);
      if (!authorized(req)) return reply(res, 401, `${NOT_PAIRED}\n`);
      // The one POST here is the zip, which the app builds; every read is a media file.
      if (req.method !== "POST" && options.onMedia) return options.onMedia(req, res);
      return proxy(req, res, options.upstreamPort, options.upstreamKey);
    }
    const handler = options[hook!];
    if (!handler) return notFound();
    if (route === "pair" || route === "logout") return handler(req, res);
    const write = req.method?.toUpperCase() === "POST";
    if (write && !isSameOriginPost(req.headers)) return refuse(res, 403, WRONG_ORIGIN);
    if (!authorized(req)) return refuse(res, 401, NOT_PAIRED);
    const token = readSessionCookie(req.headers.cookie);
    if (route === "favorites-set" && !options.canFavorite?.(token)) return refuse(res, 403, FAVORITES_FORBIDDEN);
    if ((route === "downloads-start" || route === "downloads-stop") && !options.canDownload?.(token)) return refuse(res, 403, DOWNLOAD_FORBIDDEN);
    return handler(req, res);
  };
  return (req: IncomingMessage, res: ServerResponse): void => {
    try {
      answer(req, res);
    } catch (error) {
      // Which phones are paired can't be read right now. A 401 would have the phone ask to be paired again.
      console.error("grabberX: a request from a phone couldn't be checked.", error);
      if (res.headersSent) res.destroy();
      else refuse(res, 503, "The PC couldn't answer just now. Try again in a moment.");
    }
  };
}

/**
 * How long a quiet connection waits before the PC asks whether the phone is still there. One that left the Wi-Fi or
 * fell asleep closes nothing, and without the question its connection would count as open until grabberX restarts.
 */
const KEEP_ALIVE_MS = 60_000;

/** A phone on plain HTTP has a connection for each file. */
export const MAX_CONNECTIONS_PER_PEER = ROOM_AT_ONCE;

export interface GatewayHandle {
  server: Server;
  port: number;
  setTlsContext?(tls: { key: string; cert: string }): void;
  close(): Promise<void>;
}

export function startGateway(options: GatewayOptions & { port: number; host?: string }): Promise<GatewayHandle> {
  const handler = createGatewayHandler(options);
  const httpServer = createHttpServer(handler);
  httpServer.headersTimeout = 15_000;
  httpServer.requestTimeout = 0; // a long video stream is one request
  httpServer.maxHeadersCount = 64;

  // TLS serves HTTP/2 (ALPN `h2`) with automatic HTTP/1.1 fallback (`allowHTTP1: true`) so Android OkHttp
  // multiplexes bursts of thumbnail requests over one TLS socket instead of queueing behind HTTP/1.1's 5-socket cap.
  const sessions = new Set<ServerHttp2Session>();
  let httpsServer: Http2SecureServer | null = null;
  if (options.tls) {
    const { key, cert } = options.tls;
    httpsServer = createHttp2SecureServer(
      { key, cert, allowHTTP1: true, settings: { maxConcurrentStreams: ROOM_AT_ONCE, initialWindowSize: 1024 * 1024 } },
      (req, res) => handler(req as unknown as IncomingMessage, res as unknown as ServerResponse),
    );
    httpsServer.on("session", (session: ServerHttp2Session) => {
      sessions.add(session);
      session.once("close", () => sessions.delete(session));
      session.on("error", () => session.destroy());
    });
    httpsServer.on("tlsClientError", (_err, socket: TLSSocket) => socket.destroy());
  }

  const sockets = new Set<Socket>();
  /** Each phone's open connections, the oldest first. */
  const perPeer = new Map<string, Set<Socket>>();

  function acceptSocket(socket: Socket): boolean {
    const peer = socket.remoteAddress ? normalizeAddress(socket.remoteAddress) : "";
    if (!isPrivatePeer(peer)) {
      socket.destroy();
      return false;
    }
    const open = perPeer.get(peer) ?? new Set();
    perPeer.set(peer, open);
    // The oldest gives way, not the new one: that many are open only where a phone left them behind, and turning the
    // new one away would lock the phone out for good.
    if (open.size >= MAX_CONNECTIONS_PER_PEER) {
      const [oldest] = open;
      open.delete(oldest!);
      oldest!.destroy();
    }
    open.add(socket);
    sockets.add(socket);
    socket.setKeepAlive(true, KEEP_ALIVE_MS);
    socket.on("close", () => {
      sockets.delete(socket);
      open.delete(socket);
      if (open.size === 0 && perPeer.get(peer) === open) perPeer.delete(peer);
    });
    return true;
  }

  /** The first byte says which server a socket is for: 0x16 is a TLS handshake, anything else plain HTTP. */
  function sniff(socket: Socket, secure: Http2SecureServer): void {
    if (!acceptSocket(socket)) return;
    const cleanup = () => {
      clearTimeout(timer);
      socket.removeListener("readable", onReadable);
      socket.removeListener("error", onError);
      socket.removeListener("close", cleanup);
    };
    const onReadable = () => {
      const chunk = socket.read(1) as Buffer | null;
      if (!chunk) return;
      cleanup();
      socket.unshift(chunk);
      if (chunk[0] !== 0x16) {
        httpServer.emit("connection", socket);
        return;
      }
      const localIp = socket.localAddress ? normalizeAddress(socket.localAddress) : "";
      const updated = localIp ? options.tls?.ensureHost?.(localIp) : null;
      if (updated) secure.setSecureContext({ key: updated.key, cert: updated.cert });
      secure.emit("connection", socket);
    };
    const onError = () => {
      cleanup();
      socket.destroy();
    };
    const timer = setTimeout(onError, 10_000);
    timer.unref();
    socket.on("readable", onReadable);
    socket.on("error", onError);
    socket.once("close", cleanup);
  }

  // With TLS, a plain TCP server sniffs each socket, so both http:// and https:// work on the same port.
  const secure = httpsServer;
  const server: Server = secure ? createNetServer({ pauseOnConnect: true }, (socket) => sniff(socket, secure)) : httpServer;
  if (!secure) httpServer.on("connection", acceptSocket);

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host ?? "0.0.0.0", () => {
      server.off("error", reject);
      // A connection that couldn't be taken. Without a listener it would end the whole server.
      server.on("error", (error) => console.error("grabberX: the mobile gallery couldn't take a connection.", error));
      const address = server.address();
      resolve({
        server,
        port: typeof address === "object" && address ? address.port : options.port,
        setTlsContext: secure ? ({ key, cert }) => secure.setSecureContext({ key, cert }) : undefined,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
            httpServer.closeAllConnections();
            for (const session of sessions) session.destroy();
            for (const socket of sockets) socket.destroy();
          }),
      });
    });
  });
}
