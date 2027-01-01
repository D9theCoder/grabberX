import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { join } from "node:path";
import { z } from "zod";
import type { DriveAuthPublic } from "@grabberx/shared/lib/drive";
import { driveApiBase, driveAuthBase, driveTokenUrl, perHome } from "@/server/drive/settings";
import { serial } from "@/server/pool";
import { gatherHome, readJson, writeJson } from "@/server/store";

const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000;
const EXPIRY_SKEW_MS = 60 * 1000;
const EXPIRED_MESSAGE = "Google sign-in expired. Sign in again in Settings.";

export class DriveAuthError extends Error {
  constructor(
    readonly kind: "signed_out" | "expired" | "offline" | "other",
    message: string,
  ) {
    super(message);
  }
}

const secret = z.string().trim().min(1).optional().catch(undefined);
const storedSchema = z
  .object({
    clientId: z.string().trim().catch(""),
    clientSecret: secret,
    accessToken: secret,
    refreshToken: secret,
    expiresAt: z.number().optional().catch(undefined),
    expired: z.boolean().catch(false),
    email: z.string().optional().catch(undefined),
    displayName: z.string().optional().catch(undefined),
  })
  .catch({ clientId: "", expired: false });

type StoredDriveAuth = z.infer<typeof storedSchema>;

interface PendingSignIn {
  server: Server;
  authUrl: string;
  timer: ReturnType<typeof setTimeout>;
}

const runtime = () =>
  perHome("drive.auth", () => ({ pending: null as PendingSignIn | null, refreshing: null as Promise<string> | null, writes: serial() }));
const authFile = () => join(gatherHome(), "drive-auth.json");

async function readAuth(): Promise<StoredDriveAuth> {
  return storedSchema.parse(await readJson(authFile()));
}

/** One change at a time, on what is stored by then, so a late token refresh can't undo a sign-out. Null keeps it. */
function updateAuth(change: (current: StoredDriveAuth) => Partial<StoredDriveAuth> | null): Promise<void> {
  return runtime().writes(async () => {
    const next = change(await readAuth());
    if (next) await writeJson(authFile(), { version: 1, ...next }, { durable: true });
  });
}

/** Public auth summary safe to send to the browser. Never exposes tokens or secrets. */
export async function getDriveAuthPublic(): Promise<DriveAuthPublic> {
  const auth = await readAuth();
  const { pending } = runtime();
  const { clientId } = auth;
  const signedIn = Boolean(auth.accessToken || auth.refreshToken);
  return {
    connected: signedIn && !auth.expired,
    expired: signedIn && auth.expired,
    email: auth.email,
    displayName: auth.displayName,
    hasClientId: clientId.length > 0,
    clientIdPreview: clientId.length > 24 ? `${clientId.slice(0, 12)}…${clientId.slice(-10)}` : clientId || undefined,
    hasClientSecret: Boolean(auth.clientSecret),
    signingIn: pending !== null,
    authUrl: pending?.authUrl,
  };
}

export async function saveDriveCredentials(input: { clientId: string; clientSecret?: string }): Promise<DriveAuthPublic> {
  const clientId = input.clientId.trim();
  if (clientId.length > 300) throw new Error("That Client ID is too long.");
  await updateAuth((current) => {
    const clientSecret = input.clientSecret === undefined ? current.clientSecret : input.clientSecret.trim() || undefined;
    // Tokens belong to the client they were issued to.
    return clientId === current.clientId ? { ...current, clientSecret } : { clientId, clientSecret };
  });
  return getDriveAuthPublic();
}

export function cancelDriveSignIn(): void {
  const state = runtime();
  if (!state.pending) return;
  clearTimeout(state.pending.timer);
  state.pending.server.close();
  state.pending = null;
}

export async function signOutDrive(): Promise<DriveAuthPublic> {
  cancelDriveSignIn();
  await updateAuth(({ clientId, clientSecret }) => ({ clientId, clientSecret }));
  return getDriveAuthPublic();
}

/**
 * The sign-in itself, for a phone allowed to read Drive without this PC (`phone-access.ts`, its only caller). Null when
 * signed out or expired. No access token: the phone gets its own from Google.
 */
export async function readDriveSignIn(): Promise<{ clientId: string; clientSecret?: string; refreshToken: string } | null> {
  const { clientId, clientSecret, refreshToken, expired } = await readAuth();
  if (!clientId || !refreshToken || expired) return null;
  return { clientId, ...(clientSecret ? { clientSecret } : {}), refreshToken };
}

/** With `refreshToken`, only if that is still the sign-in on file. */
export function markDriveAuthExpired(refreshToken?: string): Promise<void> {
  return updateAuth((current) =>
    current.expired || (refreshToken !== undefined && current.refreshToken !== refreshToken)
      ? null
      : { ...current, accessToken: undefined, expired: true },
  );
}

interface TokenReply {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

async function requestToken(clientSecret: string | undefined, fields: Record<string, string>) {
  const response = await fetch(driveTokenUrl(), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...fields, ...(clientSecret ? { client_secret: clientSecret } : {}) }).toString(),
  });
  const body = (await response.json().catch(() => ({}))) as TokenReply;
  const lifetime = typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : 3600;
  return { response, body, expiresAt: Date.now() + lifetime * 1000 };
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

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

/** The page the browser lands on after Google. `detail` can carry Google's own error text, so both are escaped. */
function replyPage(res: ServerResponse, status: number, rawTitle: string, rawDetail: string): void {
  const title = escapeHtml(rawTitle);
  const detail = escapeHtml(rawDetail);
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    "x-content-type-options": "nosniff",
  });
  res.end(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${title}</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;max-width:440px;margin:14vh auto;padding:0 24px;color:#1d1d1f;line-height:1.5}h1{font-size:18px;margin:0 0 8px}p{font-size:14px;color:#6e6e73;margin:0}</style>
</head>
<body><h1>${title}</h1><p>${detail}</p></body>
</html>`);
}

interface SignInRequest {
  state: string;
  verifier: string;
  redirectUri: string;
  onSignedIn?: () => void;
}

async function handleCallback(server: Server, request: SignInRequest, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const current = () => runtime().pending?.server === server;
  const url = new URL(req.url || "/", request.redirectUri);
  if (!current() || url.pathname !== "/callback") {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end(current() ? "Not found." : "This sign-in has ended. Start again in grabberX.");
    return;
  }
  if (url.searchParams.get("state") !== request.state) {
    replyPage(res, 400, "Sign-in check failed", "The response did not match this sign-in request. Return to grabberX and try again.");
    return;
  }
  const code = url.searchParams.get("code");
  if (url.searchParams.get("error") || !code) {
    cancelDriveSignIn();
    replyPage(res, 200, "Sign-in cancelled", "Google Drive was not connected. You can close this tab and return to grabberX.");
    return;
  }
  try {
    const { clientId, clientSecret } = await readAuth();
    const { response, body, expiresAt } = await requestToken(clientSecret, {
      client_id: clientId,
      code,
      code_verifier: request.verifier,
      grant_type: "authorization_code",
      redirect_uri: request.redirectUri,
    });
    const accessToken = body.access_token;
    if (!response.ok || !accessToken) throw new Error(body.error_description || body.error || "Google rejected the sign-in code.");
    const identity = await fetchUserIdentity(accessToken);
    // Cancelled, or signed out, while Google was answering.
    if (!current()) return replyPage(res, 200, "Sign-in cancelled", "Google Drive was not connected.");
    await updateAuth((saved) => ({
      ...saved,
      accessToken,
      refreshToken: body.refresh_token ?? saved.refreshToken,
      expiresAt,
      expired: false,
      email: identity.email ?? saved.email,
      displayName: identity.displayName ?? saved.displayName,
    }));
    cancelDriveSignIn();
    replyPage(res, 200, "Signed in to Google Drive", "You can close this tab and return to grabberX.");
    request.onSignedIn?.();
  } catch (caught) {
    cancelDriveSignIn();
    replyPage(res, 500, "Couldn't sign in", caught instanceof Error ? caught.message : "The sign-in didn't finish. Try again.");
  }
}

/**
 * Starts an OAuth 2.0 + PKCE loopback sign-in flow on an ephemeral `127.0.0.1` port and returns
 * the Google authorization URL to open in the user's browser.
 */
export async function startDriveSignIn(onSignedIn?: () => void): Promise<{ authUrl: string; redirectUri: string }> {
  const { clientId } = await readAuth();
  if (!clientId) throw new Error("Save your Google OAuth Client ID before signing in.");
  const verifier = randomBytes(32).toString("base64url");
  const request: SignInRequest = { state: randomBytes(16).toString("base64url"), verifier, redirectUri: "", onSignedIn };
  const server: Server = createServer((req, res) => void handleCallback(server, request, req, res));

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Couldn't open a port on this PC for the Google sign-in. Try again.");
  }
  request.redirectUri = `http://127.0.0.1:${address.port}/callback`;
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: request.redirectUri,
    response_type: "code",
    scope: DRIVE_SCOPE,
    access_type: "offline",
    prompt: "consent",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state: request.state,
  });
  const authUrl = `${driveAuthBase()}/o/oauth2/v2/auth?${query}`;

  // Right before taking its place, so two clicks can't leave the first one's server listening.
  cancelDriveSignIn();
  const timer = setTimeout(cancelDriveSignIn, SIGN_IN_TIMEOUT_MS);
  timer.unref();
  runtime().pending = { server, authUrl, timer };
  return { authUrl, redirectUri: request.redirectUri };
}

async function performRefresh(): Promise<string> {
  const used = await readAuth();
  const expire = async () => {
    await markDriveAuthExpired(used.refreshToken);
    return new DriveAuthError("expired", EXPIRED_MESSAGE);
  };
  if (!used.clientId || !used.refreshToken) throw await expire();

  const { response, body, expiresAt } = await requestToken(used.clientSecret, {
    client_id: used.clientId,
    refresh_token: used.refreshToken,
    grant_type: "refresh_token",
  }).catch(() => {
    throw new DriveAuthError("offline", "Can't reach Google to refresh sign-in.");
  });
  if (response.status === 400 || response.status === 401 || body.error === "invalid_grant") throw await expire();
  const accessToken = body.access_token;
  if (!response.ok || !accessToken) {
    throw new DriveAuthError("other", body.error_description || body.error || `Google didn't renew the sign-in (error ${response.status}).`);
  }
  await updateAuth((current) =>
    current.clientId === used.clientId && current.refreshToken === used.refreshToken
      ? { ...current, accessToken, refreshToken: body.refresh_token ?? current.refreshToken, expiresAt, expired: false }
      : null,
  );
  return accessToken;
}

/** Returns a valid Bearer access token, refreshing automatically when near expiry. */
export async function getValidDriveAccessToken(forceRefresh = false): Promise<string> {
  // In line with the writes: on Windows a file being replaced can't be read, which would look like being signed out.
  const current = await runtime().writes(readAuth);
  if (current.expired) throw new DriveAuthError("expired", EXPIRED_MESSAGE);
  if (!current.accessToken && !current.refreshToken) throw new DriveAuthError("signed_out", "Not signed in to Google Drive.");
  if (!forceRefresh && current.accessToken && current.expiresAt && Date.now() + EXPIRY_SKEW_MS < current.expiresAt) {
    return current.accessToken;
  }
  const state = runtime();
  state.refreshing ??= performRefresh().finally(() => {
    state.refreshing = null;
  });
  return state.refreshing;
}
