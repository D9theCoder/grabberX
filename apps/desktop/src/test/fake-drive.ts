import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { buffer } from "node:stream/consumers";
import { afterEach, beforeEach, expect } from "vitest";
import { GET as mediaGet } from "@/app/api/media/route";
import { cancelDriveSignIn, saveDriveCredentials, startDriveSignIn } from "@/server/drive/auth";
import { getDriveEngine, stopDriveEngine } from "@/server/drive/engine";
import { resetDriveSettingsCache, saveDriveSettings } from "@/server/drive/settings";
import { saveSettings } from "@/server/store";
import { listen, makeSandbox } from "@/test/kit";
import type { Sandbox } from "@/test/kit";

/** A local stand-in for the parts of Google Drive and Google sign-in that grabberX calls. */
interface Metadata {
  name?: string;
  mimeType?: string;
  parents?: string[];
  appProperties?: Record<string, string>;
}

interface FakeDriveNode extends Required<Omit<Metadata, "appProperties">> {
  id: string;
  data: Buffer;
  modifiedTime: string;
  appProperties?: Record<string, string>;
  thumbnailLink?: string;
}

const FOLDER = "application/vnd.google-apps.folder";

/** Drive's caps on custom properties: 30 of them, each at most 124 bytes with its name. */
function overPropertyLimits(properties: Record<string, string> | undefined): boolean {
  const entries = Object.entries(properties ?? {});
  return entries.length > 30 || entries.some(([key, value]) => Buffer.byteLength(key + value) > 124);
}

/** The two parts of a `multipart/related` upload, or null when it isn't put together as Drive wants it. */
function multipartOf(contentType: string, raw: Buffer): { metadata: Metadata; mimeType: string; data: Buffer } | null {
  const boundary = /^multipart\/related; boundary=(\S+)$/.exec(contentType)?.[1];
  if (!boundary) return null;
  const between = Buffer.from(`\r\n--${boundary}`);
  const first = `--${boundary}\r\n`;
  const second = raw.indexOf(between, first.length);
  const end = raw.length - between.length - 2;
  if (!raw.subarray(0, first.length).equals(Buffer.from(first)) || raw.subarray(end).toString() !== `${between.toString()}--`) return null;
  const split = (part: Buffer) => {
    const gap = part.indexOf("\r\n\r\n");
    return { type: /content-type: ([^\r\n]+)/i.exec(part.subarray(0, gap).toString())?.[1] ?? "", data: part.subarray(gap + 4) };
  };
  const metadata = split(raw.subarray(first.length, second));
  const media = split(raw.subarray(second + between.length + 2, end));
  if (!metadata.type.startsWith("application/json")) return null;
  return { metadata: JSON.parse(metadata.data.toString("utf8")) as Metadata, mimeType: media.type, data: Buffer.from(media.data) };
}

export class FakeDriveServer {
  baseUrl = "";
  stop = async () => {};
  nodes = new Map<string, FakeDriveNode>();
  sessions = new Map<string, { metadata: Metadata; chunks: Buffer[] }>();
  nextId = 1;
  requests: Array<{ method: string; url: string }> = [];
  deleteCount = 0;
  /** Files moved to Drive's trash, which its listings leave out. */
  trashed: string[] = [];
  uploadCount = 0;
  mediaDownloadCount = 0;
  /** The `Range` header of each media download; "" for a whole file. */
  mediaRanges: string[] = [];
  lastPkceChallenge: string | null = null;
  forceMode: "normal" | "rate_limit" | "expired" = "normal";
  rejectNames = new Set<string>();
  storageFull = false;
  /** Answers 503 once to the chunk that starts at this byte, keeping what came before it. */
  failChunkAt: number | null = null;
  /** How long every answer takes, so that requests made together overlap. */
  delayMs = 0;
  /** Requests carrying a file's bytes that were being answered at once: now, and at most. */
  sending = { now: 0, most: 0, mostChunks: 0, chunks: 0 };
  /** Answers 429 to every upload once this many files are in. */
  limitAfter = Infinity;
  /** Answers 429 to every download. */
  limitDownloads = false;
  validToken = "access-token-1";

  async start(): Promise<void> {
    const server = await listen((req, res) => {
      void this.handle(req, res).catch((error: NodeJS.ErrnoException) => {
        // Concurrent upload tests abort sibling requests mid-body when a pass stops or pauses.
        if (error?.code === "ECONNRESET" || error?.message === "aborted" || req.destroyed) return;
        throw error;
      });
    });
    this.baseUrl = `http://127.0.0.1:${server.port}`;
    this.stop = server.close;
  }

  seedNode(node: Omit<FakeDriveNode, "id" | "modifiedTime">): FakeDriveNode {
    const full = { ...node, id: `node-${this.nextId++}`, modifiedTime: new Date().toISOString() };
    this.nodes.set(full.id, full);
    return full;
  }

  /** Seeds a file and whatever folders of `path` are not there yet. A path ending in "/" seeds folders only. */
  seed(path: string, data: Buffer = Buffer.alloc(0), appProperties?: Record<string, string>): FakeDriveNode {
    const names = path.split("/");
    const file = names.pop()!;
    let parent = "root";
    let folder: FakeDriveNode | undefined;
    for (const name of names) {
      folder =
        [...this.nodes.values()].find((node) => node.name === name && node.parents[0] === parent) ??
        this.seedNode({ name, mimeType: FOLDER, parents: [parent], data: Buffer.alloc(0) });
      parent = folder.id;
    }
    if (!file) return folder!;
    const mimeType = file.endsWith(".mp4") ? "video/mp4" : "image/png";
    return this.seedNode({ name: file, mimeType, parents: [parent], data, appProperties });
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", this.baseUrl);
    const path = url.pathname;
    this.requests.push({ method, url: `${path}${url.search}` });
    if (method === "DELETE") this.deleteCount += 1;

    const json = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      if (res.writableEnded || res.destroyed) return;
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };
    const fail = (status: number, message: string, more: object = {}) => json(status, { error: { code: status, message, ...more } });
    const reply = (status: number, headers: Record<string, string> = {}, body?: Buffer) => {
      if (res.writableEnded || res.destroyed) return;
      res.writeHead(status, headers);
      res.end(body);
    };
    const body = () => buffer(req);
    const bodyJson = async <T>() => JSON.parse((await body()).toString("utf8")) as T;
    const tail = (prefix: string) => (path.startsWith(prefix) ? decodeURIComponent(path.slice(prefix.length)) : null);

    if (path === "/token" && method === "POST") return this.token(new URLSearchParams((await body()).toString("utf8")), json);
    if (this.forceMode === "expired" || req.headers.authorization !== `Bearer ${this.validToken}`) {
      return fail(401, "Invalid Credentials");
    }
    if (this.forceMode === "rate_limit") {
      return json(429, { error: { code: 429, message: "Rate Limit Exceeded" } }, { "retry-after": "2" });
    }
    if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    if (path === "/drive/v3/about") return json(200, { user: { emailAddress: "owner@example.com", displayName: "Owner" } });

    const refuses = (metadata: Metadata): boolean => {
      if (this.uploadCount >= this.limitAfter) json(429, { error: { code: 429, message: "Rate Limit Exceeded" } }, { "retry-after": "2" });
      else if (this.storageFull) {
        fail(403, "The user's Drive storage quota has been exceeded.", { errors: [{ reason: "storageQuotaExceeded" }] });
      } else if (this.rejectNames.has(metadata.name ?? "") || overPropertyLimits(metadata.appProperties)) fail(400, "Bad Request");
      else return false;
      return true;
    };
    const keep = ({ name = "file.bin", mimeType = "application/octet-stream", parents = [], appProperties }: Metadata, data: Buffer) => {
      this.uploadCount += 1;
      return json(200, serialize(this.seedNode({ name, mimeType, parents, appProperties, data })));
    };

    // Everything in one request: the metadata, then the bytes.
    if (path === "/upload/drive/v3/files" && url.searchParams.get("uploadType") === "multipart") {
      this.sending.most = Math.max(this.sending.most, ++this.sending.now);
      try {
        const parts = multipartOf(req.headers["content-type"] ?? "", await body());
        if (!parts || parts.data.length > 5 * 1024 * 1024) return fail(400, "Bad Request");
        if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
        if (res.destroyed || refuses(parts.metadata)) return;
        return keep({ mimeType: parts.mimeType, ...parts.metadata }, parts.data);
      } finally {
        this.sending.now -= 1;
      }
    }

    // Resumable upload: the session first, then its chunks.
    if (path === "/upload/drive/v3/files" && url.searchParams.get("uploadType") === "resumable") {
      const metadata = await bodyJson<Metadata>();
      if (refuses(metadata)) return;
      const session = `up-${this.nextId++}`;
      this.sessions.set(session, { metadata, chunks: [] });
      return reply(200, { location: `${this.baseUrl}/upload/session/${session}` });
    }
    const sessionId = tail("/upload/session/");
    if (sessionId !== null && method === "PUT") {
      const session = this.sessions.get(sessionId);
      if (!session) return fail(404, "Upload session not found");
      this.sending.mostChunks = Math.max(this.sending.mostChunks, ++this.sending.chunks);
      const chunk = await body()
        .then(async (data) => {
          if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
          return data;
        })
        .finally(() => void (this.sending.chunks -= 1));
      const range = req.headers["content-range"] ?? "";
      if (range.startsWith("bytes */")) {
        const kept = session.chunks.reduce((sum, part) => sum + part.length, 0);
        return reply(308, kept > 0 ? { range: `bytes=0-${kept - 1}` } : {});
      }
      const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
      if (match && Number(match[1]) === this.failChunkAt) {
        this.failChunkAt = null;
        return fail(503, "Backend Error");
      }
      session.chunks.push(chunk);
      if (match && Number(match[2]) + 1 < Number(match[3])) return reply(308, { range: `bytes=0-${match[2]}` });
      this.sessions.delete(sessionId);
      return keep(session.metadata, Buffer.concat(session.chunks));
    }

    if (path === "/drive/v3/files" && method === "POST") {
      const { name = "", mimeType = "", parents = [], appProperties } = await bodyJson<Metadata>();
      if (overPropertyLimits(appProperties)) return fail(400, "Bad Request");
      return json(200, serialize(this.seedNode({ name, mimeType, parents, appProperties, data: Buffer.alloc(0) })));
    }
    if (path === "/drive/v3/files") {
      const q = url.searchParams.get("q") ?? "";
      const name = /name = '([^']+)'/.exec(q)?.[1];
      const parent = /'([^']+)' in parents/.exec(q)?.[1];
      const onlyFolders = q.includes(`mimeType = '${FOLDER}'`);
      const files = [...this.nodes.values()].filter(
        (node) =>
          (!onlyFolders || node.mimeType === FOLDER) &&
          (!name || node.name === name) &&
          (!parent || node.parents.includes(parent) || (parent === "root" && node.parents.length === 0)),
      );
      return json(200, { files: files.map(serialize) });
    }

    // One file: rename (PATCH), metadata, or its bytes (with Range).
    const node = this.nodes.get(tail("/drive/v3/files/") ?? tail("/thumb/") ?? "");
    if (!node) return fail(404, "Not found");
    if (path.startsWith("/thumb/")) return reply(200, { "content-type": "image/png" }, node.data);
    if (method === "PATCH") {
      const patch = await bodyJson<{ name?: string; appProperties?: Record<string, string | null>; trashed?: boolean }>();
      if (patch.trashed) {
        this.trashed.push(node.id);
        this.nodes.delete(node.id);
      }
      if (patch.name) node.name = patch.name;
      if (patch.appProperties) {
        // Like Drive: keys are merged, and null removes one.
        const merged = Object.entries({ ...node.appProperties, ...patch.appProperties }).filter(([, value]) => value !== null);
        const properties = Object.fromEntries(merged) as Record<string, string>;
        if (overPropertyLimits(properties)) return fail(400, "Bad Request");
        node.appProperties = properties;
      }
      return json(200, serialize(node));
    }
    if (url.searchParams.get("alt") !== "media") return json(200, serialize(node));
    this.mediaDownloadCount += 1;
    this.mediaRanges.push(req.headers.range ?? "");
    if (this.limitDownloads) return fail(429, "Rate Limit Exceeded");
    const wanted = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
    const start = Number(wanted?.[1] ?? 0);
    const end = Math.min(Number(wanted?.[2] || node.data.length - 1), node.data.length - 1);
    const slice = node.data.subarray(start, end + 1);
    const headers: Record<string, string> = { "content-type": node.mimeType, "content-length": String(slice.length) };
    if (wanted) headers["content-range"] = `bytes ${start}-${end}/${node.data.length}`;
    return reply(wanted ? 206 : 200, headers, slice);
  }

  private token(form: URLSearchParams, json: (status: number, body: unknown) => void): void {
    const grant = form.get("grant_type");
    const issued = { expires_in: 3600, token_type: "Bearer" };
    if (grant === "authorization_code") {
      const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
      if (this.lastPkceChallenge && challenge !== this.lastPkceChallenge) {
        return json(400, { error: "invalid_grant", error_description: "PKCE mismatch" });
      }
      return json(200, { access_token: this.validToken, refresh_token: "refresh-token-1", ...issued });
    }
    if (grant !== "refresh_token") return json(400, { error: "unsupported_grant_type" });
    if (this.forceMode === "expired") return json(400, { error: "invalid_grant", error_description: "Token has been revoked" });
    this.validToken = `access-token-${this.nextId++}`;
    return json(200, { access_token: this.validToken, ...issued });
  }
}

const serialize = ({ data, ...node }: FakeDriveNode) => ({ ...node, size: String(data.length) });

/** Forgets what the Drive modules keep in memory, as a restart would. */
export function clearDriveSingletons(): void {
  const g = globalThis as unknown as Record<symbol, unknown>;
  for (const name of ["engine", "catalog", "cache", "auth"]) delete g[Symbol.for(`gather.drive.${name}`)];
  resetDriveSettingsCache();
}

const DRIVE_ENV = { GATHER_DRIVE_API_BASE: "", GATHER_DRIVE_AUTH_BASE: "", GATHER_DRIVE_TOKEN_URL: "/token" };

type DriveBox = Sandbox & { drive: FakeDriveServer };

/** A new fake Drive with `GATHER_*` folders of its own. `remove` ends it all. */
export async function openDriveBox(): Promise<DriveBox> {
  const drive = new FakeDriveServer();
  await drive.start();
  const own = await makeSandbox();
  for (const [name, path] of Object.entries(DRIVE_ENV)) process.env[name] = `${drive.baseUrl}${path}`;
  clearDriveSingletons();
  await saveSettings({ mediaRoot: own.media });
  const remove = async () => {
    await stopDriveEngine();
    cancelDriveSignIn();
    await drive.stop();
    for (const name of Object.keys(DRIVE_ENV)) delete process.env[name];
    await own.remove();
  };
  return { ...own, drive, remove };
}

/** A new box for every test in the file. */
export function driveSandbox(): DriveBox {
  const box = {} as DriveBox;
  beforeEach(async () => void Object.assign(box, await openDriveBox()));
  afterEach(() => box.remove());
  return box;
}

export async function signInViaLoopback(drive: FakeDriveServer): Promise<void> {
  await saveDriveCredentials({ clientId: "test-client-id.apps.googleusercontent.com", clientSecret: "test-secret" });
  const { authUrl, redirectUri } = await startDriveSignIn();
  const asked = new URL(authUrl).searchParams;
  expect(asked.get("code_challenge_method")).toBe("S256");
  expect(asked.get("scope")).toBe("https://www.googleapis.com/auth/drive.file");
  drive.lastPkceChallenge = asked.get("code_challenge");
  const callback = await fetch(`${redirectUri}?code=fake-code-123&state=${encodeURIComponent(asked.get("state")!)}`);
  expect(callback.status).toBe(200);
}

/** Signs in and syncs these accounts from now on. */
export async function connect(drive: FakeDriveServer, accounts: string[] = []): Promise<void> {
  await signInViaLoopback(drive);
  await saveDriveSettings({ enabled: true, accounts });
}

export const sync = () => getDriveEngine().syncNow();

export const uploadsStarted = (drive: FakeDriveServer, type: "resumable" | "multipart" = "resumable") =>
  drive.requests.filter((r) => r.method === "POST" && r.url.includes(`uploadType=${type}`)).length;

/** What the gallery asks the app for. */
export function media(account: string, path: string, { range, thumb }: { range?: string; thumb?: number } = {}) {
  const query = `account=${account}&path=${path}${thumb ? `&thumb=${thumb}` : ""}`;
  return mediaGet(new Request(`http://127.0.0.1/api/media?${query}`, { headers: range ? { range } : {} }));
}

export const bytesOf = async (response: Response) => Buffer.from(await response.arrayBuffer());
