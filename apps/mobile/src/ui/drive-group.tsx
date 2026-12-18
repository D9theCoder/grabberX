import { useState } from "react";
import { DRIVE_CACHE_MAX_MB, DRIVE_CACHE_MIN_MB, DRIVE_UPLOADS_MAX, DRIVE_UPLOADS_MIN } from "@grabberx/shared/lib/drive";
import type { DriveSettingsPatch, PhoneDrive } from "@grabberx/shared/lib/drive";
import { formatBytes } from "@grabberx/shared/lib/format";
import { TextButton } from "./controls";
import { DriveAccountPicker } from "./drive-account-picker";
import { DriveSyncStatus } from "./drive-sync-status";
import { CommitRow, Group, Row, SwitchRow } from "./group";

/** Google Drive on the PC, set from the phone. Signing in stays on the PC. */
export function DriveGroup({
  drive,
  locked,
  status,
  onSave,
  onCacheLimit,
  onUploads,
  onSync,
  onClearCache,
}: {
  drive: PhoneDrive;
  locked: boolean;
  status: { text: string; danger?: boolean } | null;
  onSave: (patch: DriveSettingsPatch) => void;
  onCacheLimit: (raw: string) => void;
  onUploads: (raw: string) => void;
  onSync: () => void;
  onClearCache: () => void;
}) {
  const chosen = drive.accounts.filter((account) => account.selected).length;
  const [picking, setPicking] = useState(false);

  return (
    <>
      <Group
        title="Google Drive"
        status={status}
        footer="Experimental. Only photos and videos are uploaded, and nothing is deleted. Sign in on the PC, in Settings → Drive."
      >
        <SwitchRow
          label="Sync selected accounts to Google Drive"
          value={drive.enabled}
          disabled={locked}
          onChange={(enabled) => onSave({ enabled })}
        />
        {drive.enabled ? <DriveSyncStatus drive={drive} locked={locked} onPause={(paused) => onSave({ paused })} onSync={onSync} /> : null}
        {drive.enabled ? (
          <Row
            label="Accounts to sync"
            hint={drive.accounts.length === 0 ? "No accounts in the library yet." : `${chosen} of ${drive.accounts.length} chosen`}
          >
            <TextButton label="Choose" accessibilityLabel="Choose accounts to sync" disabled={locked || drive.accounts.length === 0} onPress={() => setPicking(true)} />
          </Row>
        ) : null}
        {drive.enabled && drive.uploadConcurrency !== undefined ? (
          <CommitRow
            label="Uploads at once"
            hint={`${DRIVE_UPLOADS_MIN}–${DRIVE_UPLOADS_MAX} files. Large ones go at most two at a time.`}
            keyboard="number-pad"
            value={String(drive.uploadConcurrency)}
            disabled={locked}
            onCommit={onUploads}
          />
        ) : null}
        {drive.enabled ? (
          <CommitRow
            label="Cache limit (MB)"
            hint={`${DRIVE_CACHE_MIN_MB}–${DRIVE_CACHE_MAX_MB.toLocaleString()} MB on the PC, for Drive-only files.`}
            keyboard="number-pad"
            value={String(drive.cacheLimitMB)}
            disabled={locked}
            onCommit={onCacheLimit}
          />
        ) : null}
        {drive.enabled ? (
          <Row label="Cached Drive files" hint={`Using ${formatBytes(drive.cacheBytes)} on the PC.`}>
            <TextButton
              label="Clear"
              accessibilityLabel="Clear the Drive cache on the PC"
              disabled={locked || drive.cacheBytes === 0}
              onPress={onClearCache}
            />
          </Row>
        ) : null}
      </Group>
      <DriveAccountPicker open={picking} accounts={drive.accounts} disabled={locked} onSave={(accounts) => onSave({ accounts })} onClose={() => setPicking(false)} />
    </>
  );
}
