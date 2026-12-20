import { useState } from "react";
import { DRIVE_UPLOADS_MAX, DRIVE_UPLOADS_MIN } from "@grabberx/shared/lib/drive";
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
  onUploads,
  onSync,
  onStorage,
}: {
  drive: PhoneDrive;
  locked: boolean;
  status: { text: string; danger?: boolean } | null;
  onSave: (patch: DriveSettingsPatch) => void;
  onUploads: (raw: string) => void;
  onSync: () => void;
  /** Opens Storage, where what is cached has its limit and Clear. */
  onStorage: () => void;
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
          <Row label="Opened Drive files" hint={`${formatBytes(drive.cacheBytes)} on the PC. Their limit and Clear are in Storage.`} onPress={onStorage} />
        ) : null}
      </Group>
      <DriveAccountPicker open={picking} accounts={drive.accounts} disabled={locked} onSave={(accounts) => onSave({ accounts })} onClose={() => setPicking(false)} />
    </>
  );
}
