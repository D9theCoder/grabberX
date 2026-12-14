import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import { saveDriveCredentials, startDriveSignIn } from "@/server/drive/auth";
import { resetDriveSettingsCache } from "@/server/drive/settings";
import { saveSettings } from "@/server/store";

/** A local stand-in for the parts of Google Drive and Google sign-in that grabberX calls. */
interface FakeDriveNode {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  data: Buffer;
  modifiedTime: string;
  appProperties?: Record<string, string>;
  thumbnailLink?: string;
}

interface FakeUploadSession {
  id: string;
  metadata: {
    name?: string;
    parents?: string[];
    mimeType?: string;
    appProperties?: Record<string, string>;
  };
  chunks: Buffer[];
}

/** Drive's caps on custom properties: 30 of them, each at most 124 bytes with its name. */
function overPropertyLimits(properties: Record<string, string> | undefined): boolean {
  const entries = Object.entries(properties ?? {});
  return entries.length > 30 || entries.some(([key, value]) => Buffer.byteLength(key + value) > 124);
}

export class FakeDriveServer {
  server: Server;
  baseUrl = "";
  nodes = new Map<string, FakeDriveNode>();
  sessions = new Map<string, FakeUploadSession>();
  nextId = 1;
  requests: Array<{ method: string; url: string }> = [];
  deleteCount = 0;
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
  validToken = "access-token-1";

  constructor() {
    this.server = createServer((req, res) => {
      void this.handle(req, res);
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const addr = this.server.address() as AddressInfo;
    this.baseUrl = `http://127.0.0.1:${addr.port}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  reset(): void {
    this.nodes.clear();
    this.sessions.clear();
    this.requests = [];
    this.deleteCount = 0;
    this.uploadCount = 0;
    this.mediaDownloadCount = 0;
    this.mediaRanges = [];
    this.forceMode = "normal";
    this.rejectNames.clear();
    this.storageFull = false;
    this.failChunkAt = null;
    this.validToken = "access-token-1";
    this.lastPkceChallenge = null;
  }

  seedNode(node: Omit<FakeDriveNode, "id" | "modifiedTime"> & { id?: string; modifiedTime?: string }): FakeDriveNode {
    const id = node.id ?? `node-${this.nextId++}`;
    const full: FakeDriveNode = {
      id,
      name: node.name,
      mimeType: node.mimeType,
      parents: node.parents,
      data: node.data,
      modifiedTime: node.modifiedTime ?? new Date().toISOString(),
      appProperties: node.appProperties,
      thumbnailLink: node.thumbnailLink,
    };
    this.nodes.set(id, full);
    return full;
  }

  private async readBody(req: IncomingMessage): Promise<Buffer> {
    const parts: Buffer[] = [];
    for await (const chunk of req) parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    return Buffer.concat(parts);
  }

  private json(res: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}): void {
    res.writeHead(status, { "content-type": "application/json", ...extraHeaders });
    res.end(JSON.stringify(body));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", this.baseUrl);
    this.requests.push({ method, url: `${url.pathname}${url.search}` });
    if (method === "DELETE") this.deleteCount += 1;

    // 1. OAuth token exchange & refresh
    if (url.pathname === "/token" && method === "POST") {
      const body = new URLSearchParams((await this.readBody(req)).toString("utf8"));
      const grant = body.get("grant_type");
      if (grant === "authorization_code") {
        const verifier = body.get("code_verifier") ?? "";
        if (this.lastPkceChallenge) {
          const computed = createHash("sha256")
            .update(verifier)
            .digest("base64")
            .replace(/\+/g, "-")
            .replace(/\//g, "_")
            .replace(/=+$/, "");
          if (computed !== this.lastPkceChallenge) {
            this.json(res, 400, { error: "invalid_grant", error_description: "PKCE mismatch" });
            return;
          }
        }
        this.json(res, 200, {
          access_token: this.validToken,
          refresh_token: "refresh-token-1",
          expires_in: 3600,
          token_type: "Bearer",
        });
        return;
      }
      if (grant === "refresh_token") {
        if (this.forceMode === "expired") {
          this.json(res, 400, { error: "invalid_grant", error_description: "Token has been revoked" });
          return;
        }
        this.validToken = `access-token-${this.nextId++}`;
        this.json(res, 200, {
          access_token: this.validToken,
          expires_in: 3600,
          token_type: "Bearer",
        });
        return;
      }
      this.json(res, 400, { error: "unsupported_grant_type" });
      return;
    }

    // Check bearer auth for Drive API routes
    const authHeader = req.headers.authorization ?? "";
    if (this.forceMode === "expired" || authHeader !== `Bearer ${this.validToken}`) {
      this.json(res, 401, { error: { code: 401, message: "Invalid Credentials" } });
      return;
    }
    if (this.forceMode === "rate_limit") {
      this.json(res, 429, { error: { code: 429, message: "Rate Limit Exceeded" } }, { "retry-after": "2" });
      return;
    }

    // 2. User identity
    if (url.pathname === "/drive/v3/about" && method === "GET") {
      this.json(res, 200, { user: { emailAddress: "owner@example.com", displayName: "Owner" } });
      return;
    }

    // 3. Resumable upload initiation
    if (url.pathname === "/upload/drive/v3/files" && method === "POST" && url.searchParams.get("uploadType") === "resumable") {
      const metadata = JSON.parse((await this.readBody(req)).toString("utf8")) as FakeUploadSession["metadata"];
      if (this.storageFull) {
        const errors = [{ reason: "storageQuotaExceeded" }];
        this.json(res, 403, { error: { code: 403, message: "The user's Drive storage quota has been exceeded.", errors } });
        return;
      }
      if (this.rejectNames.has(metadata.name ?? "") || overPropertyLimits(metadata.appProperties)) {
        this.json(res, 400, { error: { code: 400, message: "Bad Request" } });
        return;
      }
      const sessionId = `up-${this.nextId++}`;
      this.sessions.set(sessionId, { id: sessionId, metadata, chunks: [] });
      res.writeHead(200, { location: `${this.baseUrl}/upload/session/${sessionId}` });
      res.end();
      return;
    }

    // 4. Resumable upload chunks
    if (url.pathname.startsWith("/upload/session/") && method === "PUT") {
      const sessionId = url.pathname.slice("/upload/session/".length);
      const session = this.sessions.get(sessionId);
      if (!session) {
        this.json(res, 404, { error: { code: 404, message: "Upload session not found" } });
        return;
      }
      const chunk = await this.readBody(req);
      const range = req.headers["content-range"] ?? "";
      if (range.startsWith("bytes */")) {
        const kept = session.chunks.reduce((sum, part) => sum + part.length, 0);
        res.writeHead(308, kept > 0 ? { range: `bytes=0-${kept - 1}` } : {});
        res.end();
        return;
      }
      const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
      if (match && Number(match[1]) === this.failChunkAt) {
        this.failChunkAt = null;
        this.json(res, 503, { error: { code: 503, message: "Backend Error" } });
        return;
      }
      session.chunks.push(chunk);
      const end = match ? Number(match[2]) : chunk.length - 1;
      const total = match ? Number(match[3]) : chunk.length;
      if (end + 1 < total) {
        res.writeHead(308, { range: `bytes=0-${end}` });
        res.end();
        return;
      }
      const combined = Buffer.concat(session.chunks);
      this.sessions.delete(sessionId);
      this.uploadCount += 1;
      const created = this.seedNode({
        name: session.metadata.name ?? "file.bin",
        mimeType: session.metadata.mimeType ?? "application/octet-stream",
        parents: session.metadata.parents ?? [],
        data: combined,
        appProperties: session.metadata.appProperties,
      });
      this.json(res, 200, this.serializeNode(created));
      return;
    }

    // 5. Folder creation
    if (url.pathname === "/drive/v3/files" && method === "POST") {
      const body = JSON.parse((await this.readBody(req)).toString("utf8")) as {
        name: string;
        mimeType: string;
        parents?: string[];
        appProperties?: Record<string, string>;
      };
      if (overPropertyLimits(body.appProperties)) {
        this.json(res, 400, { error: { code: 400, message: "Bad Request" } });
        return;
      }
      const created = this.seedNode({
        name: body.name,
        mimeType: body.mimeType,
        parents: body.parents ?? [],
        data: Buffer.alloc(0),
        appProperties: body.appProperties,
      });
      this.json(res, 200, this.serializeNode(created));
      return;
    }

    // 6. List / query files
    if (url.pathname === "/drive/v3/files" && method === "GET") {
      const q = url.searchParams.get("q") ?? "";
      const nameMatch = /name = '([^']+)'/.exec(q);
      const parentMatch = /'([^']+)' in parents/.exec(q);
      const onlyFolders = q.includes("mimeType = 'application/vnd.google-apps.folder'");
      const matches = [...this.nodes.values()].filter((node) => {
        if (onlyFolders && node.mimeType !== "application/vnd.google-apps.folder") return false;
        if (nameMatch && node.name !== nameMatch[1]) return false;
        if (parentMatch) {
          if (parentMatch[1] === "root") {
            if (node.parents.length > 0 && !node.parents.includes("root")) return false;
          } else if (!node.parents.includes(parentMatch[1]!)) {
            return false;
          }
        }
        return true;
      });
      this.json(res, 200, { files: matches.map((n) => this.serializeNode(n)) });
      return;
    }

    // 6.5. Folder/file metadata rename (PATCH)
    if (url.pathname.startsWith("/drive/v3/files/") && method === "PATCH") {
      const id = decodeURIComponent(url.pathname.slice("/drive/v3/files/".length));
      const node = this.nodes.get(id);
      if (!node) {
        this.json(res, 404, { error: { code: 404, message: "Not found" } });
        return;
      }
      const body = JSON.parse((await this.readBody(req)).toString("utf8")) as {
        name?: string;
        appProperties?: Record<string, string | null>;
      };
      if (typeof body.name === "string" && body.name.length > 0) {
        node.name = body.name;
      }
      if (body.appProperties) {
        // Like Drive: keys are merged, and null removes one.
        const merged: Record<string, string> = { ...node.appProperties };
        for (const [key, value] of Object.entries(body.appProperties)) {
          if (value === null) delete merged[key];
          else merged[key] = value;
        }
        if (overPropertyLimits(merged)) {
          this.json(res, 400, { error: { code: 400, message: "Bad Request" } });
          return;
        }
        node.appProperties = merged;
      }
      this.json(res, 200, this.serializeNode(node));
      return;
    }

    // 7. Single file metadata or media download (supports Range!)
    if (url.pathname.startsWith("/drive/v3/files/") && method === "GET") {
      const id = decodeURIComponent(url.pathname.slice("/drive/v3/files/".length));
      const node = this.nodes.get(id);
      if (!node) {
        this.json(res, 404, { error: { code: 404, message: "Not found" } });
        return;
      }
      if (url.searchParams.get("alt") === "media") {
        this.mediaDownloadCount += 1;
        const rangeHeader = req.headers.range;
        this.mediaRanges.push(rangeHeader ?? "");
        if (rangeHeader) {
          const m = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader);
          if (m) {
            const start = Number(m[1]);
            const end = m[2] ? Math.min(Number(m[2]), node.data.length - 1) : node.data.length - 1;
            const slice = node.data.subarray(start, end + 1);
            res.writeHead(206, {
              "content-type": node.mimeType,
              "content-length": String(slice.length),
              "content-range": `bytes ${start}-${end}/${node.data.length}`,
            });
            res.end(slice);
            return;
          }
        }
        res.writeHead(200, {
          "content-type": node.mimeType,
          "content-length": String(node.data.length),
        });
        res.end(node.data);
        return;
      }
      this.json(res, 200, this.serializeNode(node));
      return;
    }

    // 8. Thumbnail link
    if (url.pathname.startsWith("/thumb/") && method === "GET") {
      const id = decodeURIComponent(url.pathname.slice("/thumb/".length));
      const node = this.nodes.get(id);
      if (!node) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "image/png", "content-length": String(node.data.length) });
      res.end(node.data);
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  }

  private serializeNode(node: FakeDriveNode) {
    return {
      id: node.id,
      name: node.name,
      mimeType: node.mimeType,
      size: String(node.data.length),
      modifiedTime: node.modifiedTime,
      parents: node.parents,
      appProperties: node.appProperties,
      thumbnailLink: node.thumbnailLink,
    };
  }
}

/** Forgets what the Drive modules keep in memory, as a restart would. */
export function clearDriveSingletons(): void {
  const g = globalThis as unknown as Record<symbol, unknown>;
  delete g[Symbol.for("gather.drive.engine")];
  delete g[Symbol.for("gather.drive.catalog")];
  delete g[Symbol.for("gather.drive.cache")];
  delete g[Symbol.for("gather.drive.auth")];
  resetDriveSettingsCache();
}

export interface DriveSandbox {
  root: string;
  homeDir: string;
  mediaRoot: string;
}

/** Fresh `GATHER_*` folders pointed at `drive`, which forgets everything it held. */
export async function createDriveSandbox(drive: FakeDriveServer): Promise<DriveSandbox> {
  const root = await mkdtemp(join(tmpdir(), "gather-drive-test-"));
  const homeDir = join(root, "home");
  const mediaRoot = join(root, "library");
  await mkdir(homeDir, { recursive: true });
  await mkdir(mediaRoot, { recursive: true });

  process.env.GATHER_HOME = homeDir;
  process.env.GATHER_MEDIA_ROOT = mediaRoot;
  process.env.GATHER_DRIVE_API_BASE = drive.baseUrl;
  process.env.GATHER_DRIVE_AUTH_BASE = drive.baseUrl;
  process.env.GATHER_DRIVE_TOKEN_URL = `${drive.baseUrl}/token`;

  clearDriveSingletons();
  drive.reset();
  await saveSettings({ mediaRoot });
  return { root, homeDir, mediaRoot };
}

export async function removeDriveSandbox(sandbox: DriveSandbox | null): Promise<void> {
  delete process.env.GATHER_HOME;
  delete process.env.GATHER_MEDIA_ROOT;
  delete process.env.GATHER_DRIVE_API_BASE;
  delete process.env.GATHER_DRIVE_AUTH_BASE;
  delete process.env.GATHER_DRIVE_TOKEN_URL;
  if (sandbox) await rm(sandbox.root, { recursive: true, force: true });
}

export async function signInViaLoopback(drive: FakeDriveServer): Promise<void> {
  await saveDriveCredentials({ clientId: "test-client-id.apps.googleusercontent.com", clientSecret: "test-secret" });
  const { authUrl, redirectUri } = await startDriveSignIn();
  const parsedAuth = new URL(authUrl);
  expect(parsedAuth.searchParams.get("code_challenge_method")).toBe("S256");
  expect(parsedAuth.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/drive.file");
  drive.lastPkceChallenge = parsedAuth.searchParams.get("code_challenge");
  const state = parsedAuth.searchParams.get("state")!;

  const callbackRes = await fetch(`${redirectUri}?code=fake-code-123&state=${encodeURIComponent(state)}`);
  expect(callbackRes.status).toBe(200);
}
