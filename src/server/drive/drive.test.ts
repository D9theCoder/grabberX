import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as mediaGet } from "@/app/api/media/route";
import { isDriveSyncableFile } from "@/lib/drive";
import {
  cancelDriveSignIn,
  getDriveAuthPublic,
  saveDriveCredentials,
  startDriveSignIn,
} from "@/server/drive/auth";
import { clearDriveCache, getDriveCacheBytes } from "@/server/drive/cache";
import { listDriveAccountFiles } from "@/server/drive/catalog";
import { uploadDriveFile } from "@/server/drive/client";
import { getDriveEngine, startDriveEngineIfEnabled, stopDriveEngine } from "@/server/drive/engine";
import { getDriveSettings, resetDriveSettingsCache, saveDriveSettings } from "@/server/drive/settings";
import { listAccountMedia } from "@/server/gallery-media";
import { listAccounts } from "@/server/library";
import { saveSettings } from "@/server/store";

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

class FakeDriveServer {
  server: Server;
  baseUrl = "";
  nodes = new Map<string, FakeDriveNode>();
  sessions = new Map<string, FakeUploadSession>();
  nextId = 1;
  requests: Array<{ method: string; url: string }> = [];
  deleteCount = 0;
  uploadCount = 0;
  mediaDownloadCount = 0;
  lastPkceChallenge: string | null = null;
  forceMode: "normal" | "rate_limit" | "expired" = "normal";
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
      session.chunks.push(chunk);
      const range = req.headers["content-range"] ?? "";
      const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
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
      };
      const created = this.seedNode({
        name: body.name,
        mimeType: body.mimeType,
        parents: body.parents ?? [],
        data: Buffer.alloc(0),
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

let sandbox = "";
let mediaRoot = "";
let homeDir = "";
let fakeDrive: FakeDriveServer;
let samplePng: Buffer;

function clearGlobalDriveSingletons(): void {
  const g = globalThis as unknown as Record<symbol, unknown>;
  delete g[Symbol.for("gather.drive.engine")];
  delete g[Symbol.for("gather.drive.catalog")];
  delete g[Symbol.for("gather.drive.cache")];
  delete g[Symbol.for("gather.drive.auth")];
  resetDriveSettingsCache();
}

beforeAll(async () => {
  samplePng = await sharp({
    create: { width: 32, height: 24, channels: 4, background: { r: 60, g: 120, b: 220, alpha: 1 } },
  })
    .png()
    .toBuffer();

  fakeDrive = new FakeDriveServer();
  await fakeDrive.start();
});

afterAll(async () => {
  await stopDriveEngine();
  cancelDriveSignIn();
  await fakeDrive.stop();
  delete process.env.GATHER_HOME;
  delete process.env.GATHER_MEDIA_ROOT;
  delete process.env.GATHER_DRIVE_API_BASE;
  delete process.env.GATHER_DRIVE_AUTH_BASE;
  delete process.env.GATHER_DRIVE_TOKEN_URL;
  if (sandbox) await rm(sandbox, { recursive: true, force: true });
});

beforeEach(async () => {
  await stopDriveEngine();
  cancelDriveSignIn();
  if (sandbox) await rm(sandbox, { recursive: true, force: true });
  sandbox = await mkdtemp(join(tmpdir(), "gather-drive-test-"));
  homeDir = join(sandbox, "home");
  mediaRoot = join(sandbox, "library");
  await mkdir(homeDir, { recursive: true });
  await mkdir(mediaRoot, { recursive: true });

  process.env.GATHER_HOME = homeDir;
  process.env.GATHER_MEDIA_ROOT = mediaRoot;
  process.env.GATHER_DRIVE_API_BASE = fakeDrive.baseUrl;
  process.env.GATHER_DRIVE_AUTH_BASE = fakeDrive.baseUrl;
  process.env.GATHER_DRIVE_TOKEN_URL = `${fakeDrive.baseUrl}/token`;

  clearGlobalDriveSingletons();
  fakeDrive.nodes.clear();
  fakeDrive.sessions.clear();
  fakeDrive.requests = [];
  fakeDrive.deleteCount = 0;
  fakeDrive.uploadCount = 0;
  fakeDrive.mediaDownloadCount = 0;
  fakeDrive.forceMode = "normal";
  fakeDrive.validToken = "access-token-1";
  fakeDrive.lastPkceChallenge = null;

  await saveSettings({ mediaRoot });
});

async function signInViaLoopback(): Promise<void> {
  await saveDriveCredentials({ clientId: "test-client-id.apps.googleusercontent.com", clientSecret: "test-secret" });
  const { authUrl, redirectUri } = await startDriveSignIn();
  const parsedAuth = new URL(authUrl);
  expect(parsedAuth.searchParams.get("code_challenge_method")).toBe("S256");
  expect(parsedAuth.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/drive.file");
  fakeDrive.lastPkceChallenge = parsedAuth.searchParams.get("code_challenge");
  const state = parsedAuth.searchParams.get("state")!;

  const callbackRes = await fetch(`${redirectUri}?code=fake-code-123&state=${encodeURIComponent(state)}`);
  expect(callbackRes.status).toBe(200);
}

describe("Google Drive sync (experimental)", () => {
  it("is off by default and makes zero network requests while disabled", async () => {
    const settings = await getDriveSettings();
    expect(settings.enabled).toBe(false);
    expect(settings.accounts).toEqual([]);

    await startDriveEngineIfEnabled();
    await listAccounts();
    const res = await mediaGet(new Request("http://127.0.0.1/api/media?account=remote_only&path=Image/1.png"));
    expect(res.status).toBe(404);
    expect(fakeDrive.requests).toHaveLength(0);
  });

  it("refuses archive.sqlite3, journals, .part files, and non-media files everywhere", async () => {
    expect(isDriveSyncableFile("archive.sqlite3")).toBe(false);
    expect(isDriveSyncableFile("ARCHIVE.SQLITE3")).toBe(false);
    expect(isDriveSyncableFile("archive.sqlite3-wal")).toBe(false);
    expect(isDriveSyncableFile("archive.sqlite3-shm")).toBe(false);
    expect(isDriveSyncableFile("12345_1.jpg.part")).toBe(false);
    expect(isDriveSyncableFile(".hidden.jpg")).toBe(false);
    expect(isDriveSyncableFile("metadata.json")).toBe(false);
    expect(isDriveSyncableFile("12345_1.jpg")).toBe(true);
    expect(isDriveSyncableFile("12345_1.mp4")).toBe(true);

    const dbPath = join(mediaRoot, "archive.sqlite3");
    await writeFile(dbPath, "sqlite-header");
    await expect(
      uploadDriveFile({
        filePath: dbPath,
        name: "archive.sqlite3",
        parentId: "folder-1",
        mimeType: "application/octet-stream",
        size: 13,
        mtimeMs: Date.now(),
        appProperties: { gatherPath: "archive.sqlite3" },
      }),
    ).rejects.toThrow(/Refusing to upload/);
  });

  it("completes OAuth 2.0 + PKCE loopback sign-in and stores tokens only in GATHER_HOME", async () => {
    await signInViaLoopback();
    const pub = await getDriveAuthPublic();
    expect(pub.connected).toBe(true);
    expect(pub.email).toBe("owner@example.com");
    expect(pub.hasClientId).toBe(true);
    expect(pub.hasClientSecret).toBe(true);
    expect(pub.signingIn).toBe(false);
    // Tokens/secrets are never exposed in public auth summary.
    expect(JSON.stringify(pub)).not.toContain("access-token-1");
    expect(JSON.stringify(pub)).not.toContain("refresh-token-1");
    expect(JSON.stringify(pub)).not.toContain("test-secret");

    const authJson = await readFile(join(homeDir, "drive-auth.json"), "utf8");
    expect(authJson).toContain("refresh-token-1");
  });

  it("uploads only selected accounts, skips archive.sqlite3 and already-uploaded files, resumes after restart, and never deletes", async () => {
    await mkdir(join(mediaRoot, "acct_sync", "Image"), { recursive: true });
    await mkdir(join(mediaRoot, "acct_skip", "Image"), { recursive: true });
    const archiveOriginal = Buffer.from("SQLite format 3\0important-archive-data");
    await writeFile(join(mediaRoot, "acct_sync", "archive.sqlite3"), archiveOriginal);
    await writeFile(join(mediaRoot, "acct_sync", "Image", "100_1.png"), samplePng);
    await writeFile(join(mediaRoot, "acct_sync", "Image", "100_2.jpg.part"), "partial");
    await writeFile(join(mediaRoot, "acct_skip", "Image", "200_1.png"), samplePng);

    await signInViaLoopback();
    await saveDriveSettings({ enabled: true, accounts: ["acct_sync"] });

    const status1 = await getDriveEngine().syncNow();
    expect(status1.state).toBe("idle");
    expect(fakeDrive.uploadCount).toBe(1);
    expect(fakeDrive.deleteCount).toBe(0);

    // Verify archive.sqlite3 was never uploaded and was not modified on disk.
    const uploadedNames = [...fakeDrive.nodes.values()].map((n) => n.name);
    expect(uploadedNames).toContain("100_1.png");
    expect(uploadedNames).not.toContain("archive.sqlite3");
    expect(uploadedNames).not.toContain("100_2.jpg.part");
    expect(uploadedNames).not.toContain("200_1.png");
    expect(await readFile(join(mediaRoot, "acct_sync", "archive.sqlite3"))).toEqual(archiveOriginal);

    // Second sync pass skips what is already uploaded.
    await getDriveEngine().syncNow();
    expect(fakeDrive.uploadCount).toBe(1);

    // Simulate process restart: wipe in-memory singletons, add one new file, sync again.
    await stopDriveEngine();
    clearGlobalDriveSingletons();
    await writeFile(join(mediaRoot, "acct_sync", "Image", "101_1.png"), samplePng);
    const statusAfterRestart = await getDriveEngine().syncNow();
    expect(statusAfterRestart.state).toBe("idle");
    expect(fakeDrive.uploadCount).toBe(2);
    expect(fakeDrive.deleteCount).toBe(0);

    const catalogFiles = await listDriveAccountFiles("acct_sync");
    expect(catalogFiles.map((f) => f.path).sort()).toEqual(["Image/100_1.png", "Image/101_1.png"]);
  });

  it("shows Drive-only accounts and files seamlessly with thumbnails, full viewing, chunk-cached video Range seeking, and cache clearing", async () => {
    await signInViaLoopback();

    // Seed a remote-only account on Drive with a photo and a 5 MB synthetic video (spans 3 x 2 MB cache chunks).
    const rootFolder = fakeDrive.seedNode({
      name: "grabberX",
      mimeType: "application/vnd.google-apps.folder",
      parents: ["root"],
      data: Buffer.alloc(0),
    });
    const remoteAcctFolder = fakeDrive.seedNode({
      name: "cloud_artist",
      mimeType: "application/vnd.google-apps.folder",
      parents: [rootFolder.id],
      data: Buffer.alloc(0),
    });
    const imageFolder = fakeDrive.seedNode({
      name: "Image",
      mimeType: "application/vnd.google-apps.folder",
      parents: [remoteAcctFolder.id],
      data: Buffer.alloc(0),
    });
    const videoFolder = fakeDrive.seedNode({
      name: "Video",
      mimeType: "application/vnd.google-apps.folder",
      parents: [remoteAcctFolder.id],
      data: Buffer.alloc(0),
    });

    const photoNode = fakeDrive.seedNode({
      name: "500_1.png",
      mimeType: "image/png",
      parents: [imageFolder.id],
      data: samplePng,
      appProperties: { gatherPath: "Image/500_1.png", gatherWidth: "32", gatherHeight: "24" },
    });
    photoNode.thumbnailLink = `${fakeDrive.baseUrl}/thumb/${photoNode.id}`;

    // Build deterministic 5 MB video payload so any sought byte range can be verified exactly.
    const videoSize = 5 * 1024 * 1024;
    const videoPayload = Buffer.alloc(videoSize);
    for (let i = 0; i < videoSize; i += 4096) {
      videoPayload.writeUInt32BE(i, i);
    }
    fakeDrive.seedNode({
      name: "501_1.mp4",
      mimeType: "video/mp4",
      parents: [videoFolder.id],
      data: videoPayload,
      appProperties: { gatherPath: "Video/501_1.mp4", gatherWidth: "1280", gatherHeight: "720", gatherDuration: "12.5" },
    });

    await saveDriveSettings({ enabled: true, accounts: [] });
    await getDriveEngine().syncNow();

    // 1. Account appears in Library even with no local folder on disk.
    const accounts = await listAccounts();
    expect(accounts.some((a) => a.folder === "cloud_artist")).toBe(true);

    // 2. Gallery items appear marked `remote: true`.
    const items = await listAccountMedia("cloud_artist", true);
    expect(items).toHaveLength(2);
    expect(items.every((item) => item.remote === true)).toBe(true);

    // 3. Thumbnail request returns WebP and caches on disk.
    const thumbRes1 = await mediaGet(new Request("http://127.0.0.1/api/media?account=cloud_artist&path=Image/500_1.png&thumb=480"));
    expect(thumbRes1.status).toBe(200);
    expect(thumbRes1.headers.get("content-type")).toBe("image/webp");
    const reqsAfterThumb1 = fakeDrive.requests.length;
    const thumbRes2 = await mediaGet(new Request("http://127.0.0.1/api/media?account=cloud_artist&path=Image/500_1.png&thumb=480"));
    expect(thumbRes2.status).toBe(200);
    expect(fakeDrive.requests.length).toBe(reqsAfterThumb1);

    // 4. Full photo returns exact PNG bytes and caches on disk.
    const photoRes1 = await mediaGet(new Request("http://127.0.0.1/api/media?account=cloud_artist&path=Image/500_1.png"));
    expect(photoRes1.status).toBe(200);
    expect(Buffer.from(await photoRes1.arrayBuffer())).toEqual(samplePng);
    const downloadsAfterPhoto1 = fakeDrive.mediaDownloadCount;
    const photoRes2 = await mediaGet(new Request("http://127.0.0.1/api/media?account=cloud_artist&path=Image/500_1.png"));
    expect(photoRes2.status).toBe(200);
    expect(fakeDrive.mediaDownloadCount).toBe(downloadsAfterPhoto1);

    // 5. Video playback & seeking via HTTP Range (start + mid-file seek + cached re-seek).
    const rangeStart = await mediaGet(
      new Request("http://127.0.0.1/api/media?account=cloud_artist&path=Video/501_1.mp4", {
        headers: { range: "bytes=0-4095" },
      }),
    );
    expect(rangeStart.status).toBe(206);
    expect(rangeStart.headers.get("content-range")).toBe(`bytes 0-4095/${videoSize}`);
    expect(Buffer.from(await rangeStart.arrayBuffer())).toEqual(videoPayload.subarray(0, 4096));

    // Seek past 2 MB boundary into chunk #1 (2,500,000..2,504,095).
    const seekOffset = 2_500_000;
    const seekEnd = seekOffset + 4095;
    const rangeSeek = await mediaGet(
      new Request("http://127.0.0.1/api/media?account=cloud_artist&path=Video/501_1.mp4", {
        headers: { range: `bytes=${seekOffset}-${seekEnd}` },
      }),
    );
    expect(rangeSeek.status).toBe(206);
    expect(rangeSeek.headers.get("content-range")).toBe(`bytes ${seekOffset}-${seekEnd}/${videoSize}`);
    expect(Buffer.from(await rangeSeek.arrayBuffer())).toEqual(videoPayload.subarray(seekOffset, seekEnd + 1));

    // Seeking again inside the same 2 MB chunk hits local chunk cache with ZERO new Drive requests!
    const downloadsAfterSeek = fakeDrive.mediaDownloadCount;
    const rangeCached = await mediaGet(
      new Request("http://127.0.0.1/api/media?account=cloud_artist&path=Video/501_1.mp4", {
        headers: { range: `bytes=${seekOffset + 8192}-${seekOffset + 12287}` },
      }),
    );
    expect(rangeCached.status).toBe(206);
    expect(Buffer.from(await rangeCached.arrayBuffer())).toEqual(videoPayload.subarray(seekOffset + 8192, seekOffset + 12288));
    expect(fakeDrive.mediaDownloadCount).toBe(downloadsAfterSeek);

    // 6. Local cache reports non-zero bytes and clears cleanly without touching Drive.
    expect(await getDriveCacheBytes()).toBeGreaterThan(0);
    await clearDriveCache();
    expect(await getDriveCacheBytes()).toBe(0);
    expect(fakeDrive.deleteCount).toBe(0);
  });

  it("handles rate limits, expired sign-in, and offline state cleanly", async () => {
    await signInViaLoopback();
    await saveDriveSettings({ enabled: true, accounts: [] });

    // Rate limit (429 Retry-After)
    fakeDrive.forceMode = "rate_limit";
    const rateLimited = await getDriveEngine().syncNow();
    expect(rateLimited.state).toBe("rate_limited");
    expect(rateLimited.retryAt).not.toBeNull();

    // Expired token (401 + invalid_grant on refresh)
    fakeDrive.forceMode = "expired";
    const expired = await getDriveEngine().syncNow();
    expect(expired.state).toBe("expired");
    expect(expired.auth.expired).toBe(true);

    // Re-sign in and test offline (unreachable loopback port)
    fakeDrive.forceMode = "normal";
    await signInViaLoopback();
    process.env.GATHER_DRIVE_API_BASE = "http://127.0.0.1:1";
    const offline = await getDriveEngine().syncNow();
    expect(offline.state).toBe("offline");
  });
});
