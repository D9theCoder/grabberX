"use client";

import { useEffect, useState, useTransition } from "react";
import {
  cancelDriveSignInAction,
  clearDriveCacheAction,
  driveStatusAction,
  saveDriveCredentialsAction,
  saveDriveSettingsAction,
  signOutDriveAction,
  startDriveSignInAction,
  syncDriveNowAction,
} from "@/app/settings/drive-actions";
import { Button } from "@/components/ui/button";
import { Group, InputRow, Row } from "@/components/ui/group";
import { Notice } from "@/components/ui/notice";
import { SavedMark } from "@/components/ui/saved-mark";
import { Switch } from "@/components/ui/switch";
import { DRIVE_CACHE_MAX_MB, DRIVE_CACHE_MIN_MB, describeDriveStatus } from "@/lib/drive";
import type { DriveAccountStatus, DriveSettings, DriveSettingsPatch, DriveStatus } from "@/lib/drive";
import { formatBytes } from "@/lib/format";

const STATUS_POLL_MS = 3000;
const SWITCH_ROW = "min-h-11.5 px-3.5 py-2";

function accountSummary(account: DriveAccountStatus | undefined, selected: boolean): string {
  if (!account) return selected ? "Waiting to sync" : "";
  if (account.state === "syncing") return "Syncing…";
  if (account.state === "paused") return "Paused";
  if (account.state === "offline") return "Offline";
  if (account.state === "rate_limited") return "Rate limited";
  if (account.state === "expired") return "Sign-in expired";
  if (account.state === "error") return account.error ?? "Error";
  const parts: string[] = [];
  if (account.uploadedFiles > 0) parts.push(`${account.uploadedFiles.toLocaleString()} on Drive`);
  if (account.remoteOnlyFiles > 0) parts.push(`${account.remoteOnlyFiles.toLocaleString()} Drive-only`);
  if (account.pendingUploads > 0) parts.push(`${account.pendingUploads.toLocaleString()} waiting`);
  if (parts.length === 0) return selected ? "Ready" : "";
  return parts.join(" · ");
}

/** Settings -> Drive: experimental Google Drive sync and on-demand cache. */
export function DriveSettingsForm({
  initial,
  statusPromise,
  availableAccounts,
}: {
  initial: DriveSettings;
  statusPromise: Promise<DriveStatus | null>;
  availableAccounts: string[];
}) {
  const [settings, setSettings] = useState<DriveSettings>(initial);
  const [status, setStatus] = useState<DriveStatus | null>(null);
  const [cacheDraft, setCacheDraft] = useState(String(initial.cacheLimitMB));
  const [clientIdDraft, setClientIdDraft] = useState("");
  const [clientSecretDraft, setClientSecretDraft] = useState("");
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, startBusy] = useTransition();
  const [syncingNow, startSyncNow] = useTransition();

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve(statusPromise).then((next) => {
      if (!cancelled && next) setStatus(next);
    });
    return () => {
      cancelled = true;
    };
  }, [statusPromise]);

  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), 1500);
    return () => clearTimeout(timer);
  }, [saved]);

  const shouldPoll = settings.enabled || status?.auth.signingIn === true;
  useEffect(() => {
    if (!shouldPoll) return;
    let cancelled = false;
    const poll = async () => {
      if (document.visibilityState === "hidden") return;
      const next = await driveStatusAction().catch(() => null);
      if (!cancelled && next) setStatus(next);
    };
    const timer = setInterval(() => void poll(), STATUS_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [shouldPoll]);

  function save(patch: DriveSettingsPatch) {
    setError(null);
    startBusy(async () => {
      const result = await saveDriveSettingsAction(patch);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setSettings(result.data.settings);
      setStatus(result.data.status);
      setCacheDraft(String(result.data.settings.cacheLimitMB));
      setSaved(true);
    });
  }

  function saveCredentials() {
    setError(null);
    const trimmedId = clientIdDraft.trim();
    if (!trimmedId) {
      setError("Enter a Google OAuth Client ID first.");
      return;
    }
    startBusy(async () => {
      const result = await saveDriveCredentialsAction({
        clientId: trimmedId,
        clientSecret: clientSecretDraft.trim() ? clientSecretDraft.trim() : undefined,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setStatus(result.data);
      setClientIdDraft("");
      setClientSecretDraft("");
      setSaved(true);
    });
  }

  function startSignIn() {
    setError(null);
    startBusy(async () => {
      // Save any typed credentials first so the user does not have to click twice.
      if (clientIdDraft.trim()) {
        const savedCreds = await saveDriveCredentialsAction({
          clientId: clientIdDraft.trim(),
          clientSecret: clientSecretDraft.trim() ? clientSecretDraft.trim() : undefined,
        });
        if (!savedCreds.ok) {
          setError(savedCreds.error);
          return;
        }
        setClientIdDraft("");
        setClientSecretDraft("");
      }
      const result = await startDriveSignInAction();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setStatus(result.data.status);
      window.open(result.data.authUrl, "_blank", "noopener,noreferrer");
    });
  }

  function cancelSignIn() {
    setError(null);
    startBusy(async () => {
      const result = await cancelDriveSignInAction();
      if (!result.ok) setError(result.error);
      else setStatus(result.data);
    });
  }

  function signOut() {
    setError(null);
    startBusy(async () => {
      const result = await signOutDriveAction();
      if (!result.ok) setError(result.error);
      else setStatus(result.data);
    });
  }

  function syncNow() {
    setError(null);
    startSyncNow(async () => {
      const result = await syncDriveNowAction();
      if (!result.ok) setError(result.error);
      else setStatus(result.data);
    });
  }

  function clearCache() {
    setError(null);
    startBusy(async () => {
      const result = await clearDriveCacheAction();
      if (!result.ok) setError(result.error);
      else {
        setStatus(result.data);
        setSaved(true);
      }
    });
  }

  function toggleAccount(folder: string, checked: boolean) {
    const key = folder.toLowerCase();
    const next = checked
      ? settings.accounts.some((name) => name.toLowerCase() === key)
        ? settings.accounts
        : [...settings.accounts, folder]
      : settings.accounts.filter((name) => name.toLowerCase() !== key);
    save({ accounts: next });
  }

  const summary = status ? describeDriveStatus(status) : { headline: "Checking Google Drive…", detail: null };
  const auth = status?.auth;
  const selectedSet = new Set(settings.accounts.map((name) => name.toLowerCase()));

  const statusByAccount = new Map<string, DriveAccountStatus>();
  for (const entry of status?.accounts ?? []) {
    statusByAccount.set(entry.account.toLowerCase(), entry);
  }
  const accountList: string[] = [];
  const seenAccounts = new Set<string>();
  for (const name of [...availableAccounts, ...(status?.accounts.map((a) => a.account) ?? [])]) {
    const key = name.toLowerCase();
    if (seenAccounts.has(key)) continue;
    seenAccounts.add(key);
    accountList.push(name);
  }
  accountList.sort((a, b) => a.localeCompare(b));

  const canSignIn = Boolean(auth?.hasClientId || clientIdDraft.trim());

  return (
    <section className="flex flex-col gap-5" aria-labelledby="drive-title">
      <div className="flex items-center justify-between gap-3 px-3.5">
        <div className="flex items-baseline gap-2">
          <h2 id="drive-title" className="m-0 text-title">
            Google Drive
          </h2>
          <span className="text-small text-ink-2">Experimental</span>
        </div>
        <SavedMark on={saved} />
      </div>

      <Group foot="Off by default. When off, no Google Drive code runs and no network requests are made.">
        <Switch
          className={SWITCH_ROW}
          label="Sync selected accounts to Google Drive"
          checked={settings.enabled}
          disabled={busy}
          onChange={(enabled) => save({ enabled })}
          hint="Backs up photos and videos in the background and opens Drive-only files on demand."
        />
        {settings.enabled ? (
          // Reserve height so polling status lines never push controls down.
          <div className="flex min-h-16 flex-col gap-0.5 px-3.5 py-2.5 text-small text-ink-2" aria-live="polite">
            <span className="text-ink tabular-nums">{summary.headline}</span>
            {summary.detail ? <span className="truncate tabular-nums">{summary.detail}</span> : null}
          </div>
        ) : null}
      </Group>

      {settings.enabled ? (
        <>
          {auth?.expired ? (
            <Notice tone="warning" title="Sign-in expired">
              Sign in with Google again to resume syncing and loading Drive-only files.
            </Notice>
          ) : null}

          <Group
            title="Google account"
            foot="Tokens stay in this PC's grabberX state folder. Only files grabberX uploads to its own folder are accessible (drive.file scope)."
          >
            {auth?.connected ? (
              <Row
                label="Signed in"
                hint={auth.email ?? auth.displayName ?? "Connected to Google Drive"}
              >
                <Button loading={syncingNow} disabled={busy} onClick={syncNow}>
                  Sync now
                </Button>
                <Button variant="danger" disabled={busy || syncingNow} onClick={signOut}>
                  Sign out
                </Button>
              </Row>
            ) : (
              <>
                <InputRow
                  wide
                  label="OAuth Client ID"
                  placeholder={auth?.clientIdPreview ?? "123456-abc.apps.googleusercontent.com"}
                  value={clientIdDraft}
                  hint={auth?.hasClientId ? `Saved: ${auth.clientIdPreview}` : "Desktop app client ID from Google Cloud Console."}
                  disabled={busy}
                  onChange={(event) => setClientIdDraft(event.target.value)}
                />
                <InputRow
                  wide
                  type="password"
                  label="Client secret"
                  placeholder={auth?.hasClientSecret ? "Saved (leave empty to keep)" : "Optional unless Google requires it"}
                  value={clientSecretDraft}
                  hint="Stored only on this PC in grabberX's state folder."
                  disabled={busy}
                  onChange={(event) => setClientSecretDraft(event.target.value)}
                />
                <Row
                  label="Connection"
                  hint={
                    auth?.signingIn
                      ? "Browser tab opened. Finish signing in there."
                      : auth?.hasClientId
                        ? "Ready to sign in."
                        : "Enter your Client ID, then sign in."
                  }
                >
                  {auth?.signingIn ? (
                    <>
                      {auth.authUrl ? (
                        <a
                          href={auth.authUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-small text-accent hover:underline"
                        >
                          Open sign-in page
                        </a>
                      ) : null}
                      <Button disabled={busy} onClick={cancelSignIn}>
                        Cancel
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button disabled={busy || !clientIdDraft.trim()} onClick={saveCredentials}>
                        Save credentials
                      </Button>
                      <Button variant="primary" disabled={busy || !canSignIn} onClick={startSignIn}>
                        Sign in with Google
                      </Button>
                    </>
                  )}
                </Row>
              </>
            )}

            <details className="px-3.5 py-2.5 text-small text-ink-2">
              <summary className="cursor-pointer select-none text-ink">How to create a Google Client ID</summary>
              <ol className="mt-2 mb-0 flex flex-col gap-1.5 pl-5 leading-relaxed">
                <li>Open Google Cloud Console and create (or select) a project.</li>
                <li>Enable the Google Drive API under APIs &amp; Services → Library.</li>
                <li>Configure OAuth consent screen as External, add yourself under Test users, and save.</li>
                <li>Go to Credentials → Create Credentials → OAuth client ID → Application type: Desktop app.</li>
                <li>Copy the Client ID and Client secret into the fields above, then press Sign in with Google.</li>
              </ol>
            </details>
          </Group>

          <Group
            title="Accounts to sync"
            foot="Only photos and videos are uploaded. archive.sqlite3 is never uploaded, and local or Drive files are never deleted automatically."
          >
            <div className="px-3.5 py-2">
              {accountList.length === 0 ? (
                <span className="text-small text-ink-2">No accounts in the library yet.</span>
              ) : (
                <ul className="m-0 flex max-h-60 list-none flex-col divide-y divide-line overflow-y-auto rounded-md bg-surface p-0">
                  {accountList.map((folder) => {
                    const checked = selectedSet.has(folder.toLowerCase());
                    const info = accountSummary(statusByAccount.get(folder.toLowerCase()), checked);
                    return (
                      <li key={folder}>
                        <label className="flex min-h-9.5 cursor-pointer items-center justify-between gap-3 px-3 py-1.5">
                          <span className="min-w-0 truncate">{folder}</span>
                          <span className="flex flex-none items-center gap-3">
                            {info ? <span className="text-small text-ink-2 tabular-nums">{info}</span> : null}
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={busy}
                              onChange={(event) => toggleAccount(folder, event.target.checked)}
                              className="size-3.5 accent-primary"
                            />
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </Group>

          <Group title="Local cache">
            <InputRow
              label="Cache limit (MB)"
              type="number"
              min={DRIVE_CACHE_MIN_MB}
              max={DRIVE_CACHE_MAX_MB}
              value={cacheDraft}
              hint={
                status
                  ? `Using ${formatBytes(status.cacheBytes)} now for cached Drive-only files and thumbnails.`
                  : "Used for Drive-only photos, video chunks, and thumbnails."
              }
              disabled={busy}
              onChange={(event) => setCacheDraft(event.target.value)}
              onBlur={() => {
                const value = Number(cacheDraft);
                if (
                  Number.isInteger(value) &&
                  value >= DRIVE_CACHE_MIN_MB &&
                  value <= DRIVE_CACHE_MAX_MB &&
                  value !== settings.cacheLimitMB
                ) {
                  save({ cacheLimitMB: value });
                } else {
                  setCacheDraft(String(settings.cacheLimitMB));
                }
              }}
            />
            <Row
              label="Cached Drive files"
              hint="Clears temporary copies on this PC. Your library and Google Drive are not touched."
            >
              <Button disabled={busy || (status?.cacheBytes ?? 0) === 0} onClick={clearCache}>
                Clear cache
              </Button>
            </Row>
          </Group>
        </>
      ) : null}

      {error ? <Notice tone="danger">{error}</Notice> : null}
    </section>
  );
}
