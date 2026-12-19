"use client";

import { useState, useTransition } from "react";
import {
  cancelDriveSignInAction,
  clearDriveCacheAction,
  driveStatusAction,
  saveDriveCredentialsAction,
  saveDriveSettingsAction,
  setDriveEncryptionAction,
  signOutDriveAction,
  startDriveSignInAction,
  syncDriveNowAction,
} from "@/app/settings/drive-actions";
import type { DriveSettingsSaveResult } from "@/app/settings/drive-actions";
import { DriveAccountPicker } from "@/components/drive-account-picker";
import { DriveEncryptionGroup } from "@/components/drive-encryption-group";
import { DriveSyncStatus } from "@/components/drive-sync-status";
import { DraftRow, SwitchRow, toggleName, useAction, useLiveStatus, useSavedFlash } from "@/components/setting-fields";
import { CheckList } from "@/components/ui/check-list";
import { Button } from "@/components/ui/button";
import { Group, InputRow, Row } from "@/components/ui/group";
import { Notice } from "@/components/ui/notice";
import { SavedMark } from "@/components/ui/saved-mark";
import { DRIVE_CACHE_MAX_MB, DRIVE_CACHE_MIN_MB, DRIVE_UPLOADS_MAX, DRIVE_UPLOADS_MIN, describeDriveAccount } from "@grabberx/shared/lib/drive";
import type { DriveAccountStatus, DriveKeyStatus, DriveSettings, DriveSettingsPatch, DriveStatus } from "@grabberx/shared/lib/drive";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";

const STATUS_POLL_MS = 3000;

/** Settings -> Drive: experimental Google Drive sync and on-demand cache. */
export function DriveSettingsForm({
  initial,
  initialKey,
  statusPromise,
  availableAccounts,
  driveOnlyAccounts,
}: {
  initial: DriveSettings;
  /** Known when the page is served, so the encryption rows don't change shape once the status arrives. */
  initialKey: DriveKeyStatus;
  statusPromise: Promise<DriveStatus | null>;
  availableAccounts: string[];
  /** Accounts only on Drive, which can be kept whole on this PC. */
  driveOnlyAccounts: string[];
}) {
  const [settings, setSettings] = useState(initial);
  // While a sign-in waits in the browser the status is read even with sync off.
  const [status, setStatus] = useLiveStatus(
    statusPromise,
    driveStatusAction,
    (current) => settings.enabled || current?.auth.signingIn === true,
    STATUS_POLL_MS,
  );
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [saved, setSaved] = useSavedFlash();
  const [picking, setPicking] = useState(false);
  const { busy, error, setError, run } = useAction();
  const [syncingNow, startSyncNow] = useTransition();

  const keptSet = new Set(settings.keepOnPc.map((name) => name.toLowerCase()));
  const keep = status?.keep;

  function apply(data: DriveSettingsSaveResult) {
    setSettings(data.settings);
    setStatus(data.status);
    setSaved(true);
  }

  const save = (patch: DriveSettingsPatch) => run(() => saveDriveSettingsAction(patch), apply);

  async function saveAccounts(accounts: string[]) {
    const result = await saveDriveSettingsAction({ accounts });
    if (result.ok) apply(result.data);
    return result;
  }

  const credentials = () => ({ clientId: clientId.trim(), clientSecret: clientSecret.trim() || undefined });

  function forgetDrafts() {
    setClientId("");
    setClientSecret("");
  }

  function saveCredentials() {
    if (!clientId.trim()) return setError("Enter a Google OAuth Client ID first.");
    run(
      () => saveDriveCredentialsAction(credentials()),
      (next) => {
        setStatus(next);
        forgetDrafts();
        setSaved(true);
      },
    );
  }

  function startSignIn() {
    run(
      async () => {
        // Save any typed credentials first so the user does not have to click twice.
        if (clientId.trim()) {
          const stored = await saveDriveCredentialsAction(credentials());
          if (!stored.ok) return stored;
          forgetDrafts();
        }
        return startDriveSignInAction();
      },
      (data) => {
        setStatus(data.status);
        window.open(data.authUrl, "_blank", "noopener,noreferrer");
      },
    );
  }

  function syncNow() {
    setError(null);
    startSyncNow(async () => {
      const result = await syncDriveNowAction();
      if (!result.ok) setError(result.error);
      else setStatus(result.data);
    });
  }

  const auth = status?.auth;
  const selectedSet = new Set(settings.accounts.map((name) => name.toLowerCase()));

  const statusByAccount = new Map<string, DriveAccountStatus>(
    status?.accounts.map((entry) => [entry.account.toLowerCase(), entry]),
  );
  const names = new Map<string, string>();
  for (const name of [...availableAccounts, ...(status?.accounts.map((entry) => entry.account) ?? [])]) {
    if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
  }
  const accountList = [...names.values()].sort((a, b) => a.localeCompare(b));

  return (
    <section className="flex flex-col gap-5" aria-labelledby="drive-title">
      <div className="flex items-center justify-between gap-3 px-3.5 glass:px-4.5">
        <div className="flex items-baseline gap-2">
          <h2 id="drive-title" className="m-0 text-title">
            Google Drive
          </h2>
          <span className="text-small text-ink-2">Experimental</span>
        </div>
        <SavedMark on={saved === true} />
      </div>

      <Group>
        <SwitchRow
          label="Sync selected accounts to Google Drive"
          info="While this is off, grabberX never contacts Google."
          checked={settings.enabled}
          disabled={busy}
          onChange={(enabled) => save({ enabled })}
          hint="Backs up photos and videos in the background and opens Drive-only files on demand."
        />
        {settings.enabled ? (
          <DriveSyncStatus status={status} busy={busy} starting={syncingNow} onPause={(paused) => save({ paused })} onSync={syncNow} />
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
            info="The sign-in is kept on this PC, and on a phone you allow in Phones. grabberX can only open the files it uploaded itself."
          >
            {auth?.connected ? (
              <Row label="Signed in" hint={auth.email ?? auth.displayName ?? "Connected to Google Drive"}>
                <Button variant="danger" disabled={busy || syncingNow} onClick={() => run(signOutDriveAction, setStatus)}>
                  Sign out
                </Button>
              </Row>
            ) : (
              <>
                <InputRow
                  wide
                  label="OAuth Client ID"
                  placeholder={auth?.clientIdPreview ?? "123456-abc.apps.googleusercontent.com"}
                  value={clientId}
                  hint={auth?.hasClientId ? `Saved: ${auth.clientIdPreview}` : "Desktop app client ID from Google Cloud Console."}
                  disabled={busy}
                  onChange={(event) => setClientId(event.target.value)}
                />
                <InputRow
                  wide
                  type="password"
                  label="Client secret"
                  placeholder={auth?.hasClientSecret ? "Saved (leave empty to keep)" : "Optional unless Google requires it"}
                  value={clientSecret}
                  hint="Stored only on this PC in grabberX's state folder."
                  disabled={busy}
                  onChange={(event) => setClientSecret(event.target.value)}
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
                        <a href={auth.authUrl} target="_blank" rel="noopener noreferrer" className="text-small text-link hover:underline">
                          Open sign-in page
                        </a>
                      ) : null}
                      <Button disabled={busy} onClick={() => run(cancelDriveSignInAction, setStatus)}>
                        Cancel
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button disabled={busy || !clientId.trim()} onClick={saveCredentials}>
                        Save credentials
                      </Button>
                      <Button variant="primary" disabled={busy || !(auth?.hasClientId || clientId.trim())} onClick={startSignIn}>
                        Sign in with Google
                      </Button>
                    </>
                  )}
                </Row>
              </>
            )}

            <details data-group-text className="px-3.5 py-3 text-small text-ink-2">
              <summary className="cursor-pointer select-none text-ink">How to create a Google Client ID</summary>
              <ol className="mt-2 mb-0 flex flex-col gap-1.5 pl-5 leading-relaxed">
                <li>Open Google Cloud Console and create (or select) a project.</li>
                <li>Enable the Google Drive API under APIs &amp; Services → Library.</li>
                <li>Set up the OAuth consent screen with the user type External.</li>
                <li>On its Audience page, press Publish app. While the app stays in Testing, Google signs you out after 7 days.</li>
                <li>Go to Credentials → Create Credentials → OAuth client ID → Application type: Desktop app.</li>
                <li>Copy the Client ID and Client secret into the fields above, then press Sign in with Google.</li>
              </ol>
            </details>
          </Group>

          <DriveEncryptionGroup
            encrypt={settings.encrypt}
            // A status fetched while Drive was still off knows nothing about the key.
            keys={status?.enabled ? status.encryption : initialKey}
            disabled={busy}
            onEncrypt={(encrypt) => run(() => setDriveEncryptionAction(encrypt), apply)}
            onStatus={(next) => {
              setStatus(next);
              setSaved(true);
            }}
            onError={setError}
          />

          <Group
            title="Accounts to sync"
            info="Only photos and videos are uploaded. archive.sqlite3 is never uploaded, and local or Drive files are never deleted automatically."
          >
            <Row
              label="Accounts"
              hint={
                accountList.length === 0
                  ? "No accounts in the library yet."
                  : `${accountList.filter((folder) => selectedSet.has(folder.toLowerCase())).length} of ${formatCount(accountList.length)} chosen`
              }
            >
              <Button disabled={busy || accountList.length === 0} onClick={() => setPicking(true)}>
                Choose…
              </Button>
            </Row>
            <DraftRow
              label="Uploads at once"
              type="number"
              min={DRIVE_UPLOADS_MIN}
              max={DRIVE_UPLOADS_MAX}
              value={String(settings.uploadConcurrency)}
              hint={`${DRIVE_UPLOADS_MIN} to ${DRIVE_UPLOADS_MAX} files. Large ones go at most two at a time.`}
              disabled={busy}
              onCommit={(text) => {
                const value = Number(text);
                const usable = Number.isInteger(value) && value >= DRIVE_UPLOADS_MIN && value <= DRIVE_UPLOADS_MAX;
                if (!usable || value === settings.uploadConcurrency) return false;
                save({ uploadConcurrency: value });
                return undefined;
              }}
            />
          </Group>

          <DriveAccountPicker
            open={picking}
            accounts={accountList}
            selected={settings.accounts}
            note={(folder) => describeDriveAccount(statusByAccount.get(folder.toLowerCase()), selectedSet.has(folder.toLowerCase())) || "Not synced"}
            onSave={saveAccounts}
            onClose={() => setPicking(false)}
          />

          <Group
            title="Keep on this PC"
            info="Every file of an account that is only on Drive is downloaded to this PC once, to open with no network. What is kept takes no room from the cache limit and is never cleared to make room."
            foot={
              keep && keep.total > 0
                ? `${formatCount(keep.done)} of ${formatCount(keep.total)} files here${keep.running ? ", downloading the rest" : ""}${keep.failed > 0 ? `, ${formatCount(keep.failed)} couldn't be downloaded` : ""}.`
                : undefined
            }
          >
            <CheckList
              items={driveOnlyAccounts}
              checked={(folder) => keptSet.has(folder.toLowerCase())}
              onToggle={(folder, on) => save({ keepOnPc: toggleName(settings.keepOnPc, folder, on) })}
              disabled={busy}
              empty="No account is only on Drive."
            />
          </Group>

          <Group title="Local cache">
            <DraftRow
              label="Cache limit (MB)"
              type="number"
              min={DRIVE_CACHE_MIN_MB}
              max={DRIVE_CACHE_MAX_MB}
              value={String(settings.cacheLimitMB)}
              hint={
                status
                  ? `Using ${formatBytes(status.cacheBytes)} now for cached Drive-only files and thumbnails.`
                  : "Used for Drive-only photos, video chunks, and thumbnails."
              }
              disabled={busy}
              onCommit={(text) => {
                const value = Number(text);
                const usable = Number.isInteger(value) && value >= DRIVE_CACHE_MIN_MB && value <= DRIVE_CACHE_MAX_MB;
                if (!usable || value === settings.cacheLimitMB) return false;
                save({ cacheLimitMB: value });
                return undefined;
              }}
            />
            <Row label="Cached Drive files" hint="Clears temporary copies on this PC. Your library and Google Drive are not touched.">
              <Button
                disabled={busy || (status?.cacheBytes ?? 0) === 0}
                onClick={() =>
                  run(clearDriveCacheAction, (next) => {
                    setStatus(next);
                    setSaved(true);
                  })
                }
              >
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
