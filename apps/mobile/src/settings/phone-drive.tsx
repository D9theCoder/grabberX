import { driveViewerAvailable } from "../../modules/drive-viewer";
import { listDrive, useDrive } from "../state/drive";
import { TextButton } from "../ui/controls";
import { Group, Row } from "../ui/group";

/** Whether this phone can open Google Drive by itself. The switch is on the PC, so here it is only told. */
export function PhoneDriveGroup({ allowed, away }: { allowed: boolean; away: boolean }) {
  const drive = useDrive();
  const expired = drive.held && drive.problem === "expired";

  const hint = !driveViewerAvailable
    ? "This needs Android 8 or later and the newest grabberX."
    : expired
      ? "Google's sign-in expired. Sign in again on the PC, in Settings → Drive."
      : drive.held
        ? drive.problem && away
          ? "Google Drive couldn't be read just now."
          : "On. When the PC can't be reached, photos and videos open from Google Drive."
        : (drive.refused ??
          (allowed ? "Waiting for the PC to send the access." : "Off. Turn on “Can view Google Drive away from the PC” for this phone on the PC, in Settings → Phones."));

  return (
    <Group title="On this phone">
      <Row label="Open Google Drive without the PC" hint={hint} tone={expired ? "warn" : undefined}>
        {drive.held && away ? <TextButton label="Refresh" accessibilityLabel="Read Google Drive again" onPress={() => void listDrive(true)} /> : null}
      </Row>
    </Group>
  );
}
