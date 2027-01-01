import { useState } from "react";
import { atOnceChoices } from "@grabberx/shared/lib/at-once";
import { DRIVE_UPLOADS_MAX_BEFORE } from "@grabberx/shared/lib/drive";
import type { DriveSettingsPatch, PhoneDrive } from "@grabberx/shared/lib/drive";
import { formatBytes } from "@grabberx/shared/lib/format";
import { TextButton } from "./controls";
import { DriveAccountPicker } from "./drive-account-picker";
import { DriveSyncStatus } from "./drive-sync-status";
import { AtOnceRow, Group, Row, SwitchRow } from "./group";

/** Google Drive on the PC, set from the phone. Signing in stays on the PC. */
export function DriveGroup({
  title,
  drive,
  locked,
  status,
  onSave,
  onSync,
  onStorage,
}: {
  title: string;
  drive: PhoneDrive;
  locked: boolean;
  status: { text: string; danger?: boolean } | null;
  onSave: (patch: DriveSettingsPatch) => void;
  onSync: () => void;
  /** Opens Storage, where what is cached has its limit and Clear. */
  onStorage: () => void;
}) {
  const chosen = drive.accounts.filter((account) => account.selected).length;
  const [picking, setPicking] = useState(false);

  return (
    <>
      <Group
        title={title}
        status={status}
        info="Experimental. Only photos and videos are uploaded, and nothing is deleted. Sign in on the PC, in Settings → Drive."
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
          <AtOnceRow
            label="Uploads at once"
            info="At most two large files upload at a time. If Google asks for a slower pace, fewer files upload for a while."
            choices={atOnceChoices(drive.uploadsMax ?? DRIVE_UPLOADS_MAX_BEFORE)}
            value={drive.uploadConcurrency}
            disabled={locked}
            onChange={(uploadConcurrency) => onSave({ uploadConcurrency })}
          />
        ) : null}
        {drive.enabled ? (
          <Row label="Opened Drive files" hint={`${formatBytes(drive.cacheBytes)} on the PC. Limit and Clear are in Storage.`} onPress={onStorage} />
        ) : null}
      </Group>
      <DriveAccountPicker open={picking} accounts={drive.accounts} disabled={locked} onSave={(accounts) => onSave({ accounts })} onClose={() => setPicking(false)} />
    </>
  );
}
