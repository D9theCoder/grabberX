import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cancelDriveSignIn, getDriveAuthPublic, getValidDriveAccessToken, signOutDrive } from "@/server/drive/auth";
import { getDriveCatalogVersion, listDriveAccountFiles, listDriveAccounts } from "@/server/drive/catalog";
import { getDriveEngine, stopDriveEngine } from "@/server/drive/engine";
import { saveDriveEncryption, saveDriveSettings } from "@/server/drive/settings";
import {
  clearDriveSingletons,
  createDriveSandbox,
  FakeDriveServer,
  removeDriveSandbox,
  signInViaLoopback,
} from "@/test/fake-drive";
import type { DriveSandbox } from "@/test/fake-drive";

let sandbox: DriveSandbox | null = null;
let drive: FakeDriveServer;
/** A token endpoint that holds every request until the test answers it. */
let tokens: Server;
let waiting: ServerResponse[] = [];

beforeAll(async () => {
  drive = new FakeDriveServer();
  await drive.start();
  tokens = createServer((_req, res) => waiting.push(res));
  await new Promise<void>((resolve) => tokens.listen(0, "127.0.0.1", resolve));
});

afterAll(async () => {
  await stopDriveEngine();
  cancelDriveSignIn();
  tokens.closeAllConnections();
  tokens.close();
  await drive.stop();
  await removeDriveSandbox(sandbox);
});

beforeEach(async () => {
  await stopDriveEngine();
  await removeDriveSandbox(sandbox);
  sandbox = await createDriveSandbox(drive);
  waiting = [];
  await saveDriveEncryption(false);
});

async function syncOneFile(): Promise<void> {
  await mkdir(join(sandbox!.mediaRoot, "acct", "Image"), { recursive: true });
  await writeFile(join(sandbox!.mediaRoot, "acct", "Image", "100_1.jpg"), "picture");
  await signInViaLoopback(drive);
  await saveDriveSettings({ enabled: true, accounts: ["acct"] });
  await getDriveEngine().syncNow();
}

async function tokenRequest(): Promise<ServerResponse> {
  process.env.GATHER_DRIVE_TOKEN_URL = `http://127.0.0.1:${(tokens.address() as AddressInfo).port}/token`;
  const refreshed = () => waiting.shift();
  for (let response = refreshed(); ; response = refreshed()) {
    if (response) return response;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("Drive sync", () => {
  it("answers every caller with the whole catalog while it is still loading", async () => {
    await syncOneFile();
    clearDriveSingletons();
    const [, accounts, files] = await Promise.all([getDriveCatalogVersion(), listDriveAccounts(), listDriveAccountFiles("acct")]);
    expect(accounts).toHaveLength(1);
    expect(files).toHaveLength(1);
  });

  it("keeps the catalog version through a sync that changes nothing", async () => {
    await syncOneFile();
    await getDriveEngine().syncNow();
    const version = await getDriveCatalogVersion();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await getDriveEngine().syncNow();
    expect(await getDriveCatalogVersion()).toBe(version);
  });

  it("uploads an account again after its folder was removed from Drive", async () => {
    await syncOneFile();
    expect(drive.uploadCount).toBe(1);
    drive.nodes.clear();
    await getDriveEngine().syncNow();
    expect(drive.uploadCount).toBe(2);
  });

  it("does not call the sign-in expired when Google fails to refresh it", async () => {
    await signInViaLoopback(drive);
    await saveDriveSettings({ enabled: true, accounts: [] });
    drive.validToken = "no longer the one on file";
    const pass = getDriveEngine().syncNow();
    (await tokenRequest()).writeHead(500).end();
    const status = await pass;
    expect(status.state).toBe("error");
    expect(status.retryAt).not.toBeNull();
    expect(status.auth.expired).toBe(false);
  });

  it("stays signed out when a token refresh finishes after signing out", async () => {
    await signInViaLoopback(drive);
    const refresh = getValidDriveAccessToken(true);
    const response = await tokenRequest();
    await signOutDrive();
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ access_token: "late", expires_in: 3600 }));
    await refresh;
    expect((await getDriveAuthPublic()).connected).toBe(false);
  });
});
