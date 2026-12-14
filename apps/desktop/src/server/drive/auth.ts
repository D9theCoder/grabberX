import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { DriveAuthPublic } from "@grabberx/shared/lib/drive";
import { driveApiBase, driveAuthBase, driveTokenUrl } from "@/server/drive/settings";
import { gatherHome, writeAtomic } from "@/server/store";

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000;
const EXPIRY_SKEW_MS = 60 * 1000;

export class DriveAuthError extends Error {
  constructor(
    readonly kind: "signed_out" | "expired" | "offline" | "other",
    message: string,
  ) {
    super(message);
  }
}

interface StoredDriveAuth {
  version: 1;
  clientId: string;
  clientSecret?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  expired?: boolean;
  email?: string;
  displayName?: string;
}

interface PendingSignIn {
  server: Server;
  state: string;
  verifier: string;
  redirectUri: string;
  authUrl: string;
  timer: ReturnType<typeof setTimeout>;
  onSignedIn?: () => void;
}

interface AuthRuntime {
  home: string;
  pending: PendingSignIn | null;
  refreshing: Promise<string> | null;
}

const AUTH_RUNTIME = Symbol.for("gather.drive.auth");

function authRuntime(): AuthRuntime {
  const holder = globalThis as unknown as Record<symbol, AuthRuntime | undefined>;
  const home = gatherHome();
  const existing = holder[AUTH_RUNTIME];
  if (existing && existing.home === home) return existing;
  const fresh: AuthRuntime = { home, pending: null, refreshing: null };
  holder[AUTH_RUNTIME] = fresh;
  return fresh;
}

function authFile(): string {
  return join(gatherHome(), "drive-auth.json");
}

function base64Url(bytes: Buffer): string {
  return bytes.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function generatePkce(): { verifier: string; challenge: string } {
  const verifier = base64Url(randomBytes(32));
  const challenge = base64Url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

async function readAuth(): Promise<StoredDriveAuth> {
  const empty: StoredDriveAuth = { version: 1, clientId: "" };
  try {
    const raw = await readFile(authFile(), "utf8");
    const parsed = JSON.parse(raw) as Partial<StoredDriveAuth>;
    if (typeof parsed !== "object" || parsed === null) return empty;
    return {
      version: 1,
      clientId: typeof parsed.clientId === "string" ? parsed.clientId.trim() : "",
      clientSecret: typeof parsed.clientSecret === "string" && parsed.clientSecret.trim() ? parsed.clientSecret.trim() : undefined,
      accessToken: typeof parsed.accessToken === "string" && parsed.accessToken ? parsed.accessToken : undefined,
      refreshToken: typeof parsed.refreshToken === "string" && parsed.refreshToken ? parsed.refreshToken : undefined,
      expiresAt: typeof parsed.expiresAt === "number" ? parsed.expiresAt : undefined,
      expired: parsed.expired === true,
      email: typeof parsed.email === "string" ? parsed.email : undefined,
      displayName: typeof parsed.displayName === "string" ? parsed.displayName : undefined,
    };
  } catch {
    return empty;
  }
}

async function writeAuth(auth: StoredDriveAuth): Promise<void> {
  await mkdir(gatherHome(), { recursive: true });
  await writeAtomic(authFile(), `${JSON.stringify(auth, null, 2)}\n`);
}

function previewClientId(clientId: string): string | undefined {
  if (!clientId) return undefined;
  if (clientId.length <= 24) return clientId;
  return `${clientId.slice(0, 12)}…${clientId.slice(-10)}`;
}

/** Public auth summary safe to send to the browser. Never exposes tokens or secrets. */
export async function getDriveAuthPublic(): Promise<DriveAuthPublic> {
  const [auth, rt] = [await readAuth(), authRuntime()];
  const connected = Boolean(auth.accessToken || auth.refreshToken) && !auth.expired;
  return {
    connected,
    expired: Boolean(auth.expired && (auth.refreshToken || auth.accessToken)),
    email: auth.email,
    displayName: auth.displayName,
    hasClientId: auth.clientId.length > 0,
    clientIdPreview: previewClientId(auth.clientId),
    hasClientSecret: Boolean(auth.clientSecret),
    signingIn: rt.pending !== null,
    authUrl: rt.pending?.authUrl,
  };
}

export async function saveDriveCredentials(input: { clientId: string; clientSecret?: string }): Promise<DriveAuthPublic> {
  const clientId = input.clientId.trim();
  if (clientId.length > 300) throw new Error("That Client ID is too long.");
  const current = await readAuth();
  const nextSecret =
    input.clientSecret === undefined
      ? current.clientSecret
      : input.clientSecret.trim() === ""
        ? undefined
        : input.clientSecret.trim();
  const changedClient = clientId !== current.clientId;
  const next: StoredDriveAuth = {
    ...current,
    clientId,
    clientSecret: nextSecret,
    ...(changedClient
      ? { accessToken: undefined, refreshToken: undefined, expiresAt: undefined, expired: false, email: undefined, displayName: undefined }
      : {}),
  };
  await writeAuth(next);
  return getDriveAuthPublic();
}

export function cancelDriveSignIn(): void {
  const rt = authRuntime();
  if (!rt.pending) return;
  clearTimeout(rt.pending.timer);
  try {
    rt.pending.server.close();
  } catch {
    // Already closed.
  }
  rt.pending = null;
}

function callbackHtml(title: string, detail: string): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${title}</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;max-width:440px;margin:14vh auto;padding:0 24px;color:#1d1d1f;line-height:1.5}h1{font-size:18px;margin:0 0 8px}p{font-size:14px;color:#6e6e73;margin:0}</style>
</head>
<body><h1>${title}</h1><p>${detail}</p></body>
</html>`;
}

async function fetchUserIdentity(accessToken: string): Promise<{ email?: string; displayName?: string }> {
  try {
    const response = await fetch(`${driveApiBase()}/drive/v3/about?fields=user(emailAddress,displayName)`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) return {};
    const body = (await response.json()) as { user?: { emailAddress?: string; displayName?: string } };
    return { email: body.user?.emailAddress, displayName: body.user?.displayName };
  } catch {
    return {};
  }
}

async function exchangeAuthCode(params: {
  code: string;
  redirectUri: string;
  verifier: string;
  clientId: string;
  clientSecret?: string;
}): Promise<{ accessToken: string; refreshToken?: string; expiresAt: number }> {
  const form = new URLSearchParams({
    client_id: params.clientId,
    code: params.code,
    code_verifier: params.verifier,
    grant_type: "authorization_code",
    redirect_uri: params.redirectUri,
  });
  if (params.clientSecret) form.set("client_secret", params.clientSecret);
  const response = await fetch(driveTokenUrl(), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  const body = (await response.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!response.ok || !body.access_token) {
    throw new Error(body.error_description || body.error || "Google rejected the sign-in code.");
  }
  const ttlSec = typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : 3600;
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresAt: Date.now() + ttlSec * 1000,
  };
}

/**
 * Starts an OAuth 2.0 + PKCE loopback sign-in flow on an ephemeral `127.0.0.1` port and returns
 * the Google authorization URL to open in the user's browser.
 */
export async function startDriveSignIn(onSignedIn?: () => void): Promise<{ authUrl: string; redirectUri: string }> {
  const auth = await readAuth();
  if (!auth.clientId) {
    throw new Error("Save your Google OAuth Client ID before signing in.");
  }
  cancelDriveSignIn();
  const { verifier, challenge } = generatePkce();
  const state = base64Url(randomBytes(16));

  const server = createServer(async (req, res) => {
    const rt = authRuntime();
    const pending = rt.pending;
    if (!pending) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Sign-in session ended.");
      return;
    }
    const url = new URL(req.url || "/", pending.redirectUri);
    if (url.pathname !== "/callback") {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not found.");
      return;
    }
    const returnedState = url.searchParams.get("state") ?? "";
    const error = url.searchParams.get("error");
    const code = url.searchParams.get("code");
    if (returnedState !== pending.state) {
      res.writeHead(400, { "content-type": "text/html; charset=utf-8" });
      res.end(callbackHtml("Sign-in check failed", "The response did not match this sign-in request. Return to grabberX and try again."));
      return;
    }
    if (error || !code) {
      cancelDriveSignIn();
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(callbackHtml("Sign-in cancelled", "Google Drive was not connected. You can close this tab and return to grabberX."));
      return;
    }
    try {
      const latest = await readAuth();
      const exchanged = await exchangeAuthCode({
        code,
        redirectUri: pending.redirectUri,
        verifier: pending.verifier,
        clientId: latest.clientId,
        clientSecret: latest.clientSecret,
      });
      const identity = await fetchUserIdentity(exchanged.accessToken);
      await writeAuth({
        ...latest,
        accessToken: exchanged.accessToken,
        refreshToken: exchanged.refreshToken ?? latest.refreshToken,
        expiresAt: exchanged.expiresAt,
        expired: false,
        email: identity.email ?? latest.email,
        displayName: identity.displayName ?? latest.displayName,
      });
      const notify = pending.onSignedIn;
      cancelDriveSignIn();
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(callbackHtml("Signed in to Google Drive", "You can close this tab and return to grabberX."));
      notify?.();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "Could not finish signing in.";
      cancelDriveSignIn();
      res.writeHead(500, { "content-type": "text/html; charset=utf-8" });
      res.end(callbackHtml("Couldn't sign in", message));
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Could not open a local port for Google sign-in.");
  }
  const redirectUri = `http://127.0.0.1:${address.port}/callback`;
  const authUrl = new URL(`${driveAuthBase()}/o/oauth2/v2/auth`);
  authUrl.searchParams.set("client_id", auth.clientId);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", DRIVE_SCOPE);
  authUrl.searchParams.set("access_type", "offline");
  authUrl.searchParams.set("prompt", "consent");
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("state", state);

  const timer = setTimeout(() => cancelDriveSignIn(), SIGN_IN_TIMEOUT_MS);
  timer.unref();
  authRuntime().pending = {
    server,
    state,
    verifier,
    redirectUri,
    authUrl: authUrl.toString(),
    timer,
    onSignedIn,
  };
  return { authUrl: authUrl.toString(), redirectUri };
}

export async function signOutDrive(): Promise<DriveAuthPublic> {
  cancelDriveSignIn();
  const current = await readAuth();
  await writeAuth({
    version: 1,
    clientId: current.clientId,
    clientSecret: current.clientSecret,
  });
  return getDriveAuthPublic();
}

export async function markDriveAuthExpired(): Promise<void> {
  const current = await readAuth();
  if (current.expired) return;
  await writeAuth({ ...current, accessToken: undefined, expired: true });
}

async function performRefresh(): Promise<string> {
  const current = await readAuth();
  if (!current.clientId || !current.refreshToken) {
    await markDriveAuthExpired();
    throw new DriveAuthError("expired", "Google sign-in expired. Sign in again in Settings.");
  }
  const form = new URLSearchParams({
    client_id: current.clientId,
    refresh_token: current.refreshToken,
    grant_type: "refresh_token",
  });
  if (current.clientSecret) form.set("client_secret", current.clientSecret);

  let response: Response;
  try {
    response = await fetch(driveTokenUrl(), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
  } catch {
    throw new DriveAuthError("offline", "Can't reach Google to refresh sign-in.");
  }
  const body = (await response.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (response.status === 400 || response.status === 401 || body.error === "invalid_grant") {
    await markDriveAuthExpired();
    throw new DriveAuthError("expired", "Google sign-in expired. Sign in again in Settings.");
  }
  if (!response.ok || !body.access_token) {
    throw new DriveAuthError("other", body.error_description || body.error || `Token refresh failed (${response.status}).`);
  }
  const ttlSec = typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : 3600;
  await writeAuth({
    ...current,
    accessToken: body.access_token,
    refreshToken: body.refresh_token ?? current.refreshToken,
    expiresAt: Date.now() + ttlSec * 1000,
    expired: false,
  });
  return body.access_token;
}

/** Returns a valid Bearer access token, refreshing automatically when near expiry. */
export async function getValidDriveAccessToken(forceRefresh = false): Promise<string> {
  const current = await readAuth();
  if (current.expired) {
    throw new DriveAuthError("expired", "Google sign-in expired. Sign in again in Settings.");
  }
  if (!current.accessToken && !current.refreshToken) {
    throw new DriveAuthError("signed_out", "Not signed in to Google Drive.");
  }
  if (!forceRefresh && current.accessToken && current.expiresAt && Date.now() + EXPIRY_SKEW_MS < current.expiresAt) {
    return current.accessToken;
  }
  const rt = authRuntime();
  if (!rt.refreshing) {
    rt.refreshing = performRefresh().finally(() => {
      rt.refreshing = null;
    });
  }
  return rt.refreshing;
}
