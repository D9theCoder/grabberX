import { router } from "expo-router";
import { driveViewerAvailable } from "../../modules/drive-viewer";
import { needsSecurePairing } from "../core/api";
import type { Session } from "../core/api";
import { driveAccessWords } from "../core/drive-access";
import { listDrive, useDrive } from "../state/drive";
import { TextButton } from "../ui/controls";
import { Group, Row } from "../ui/group";

/** Whether this phone can open Google Drive by itself. The switch is on the PC, so here it is only told. */
export function PhoneDriveGroup({ session, allowed, away }: { session: Session | null; allowed: boolean; away: boolean }) {
  const drive = useDrive();
  const { hint, warn, pairAgain } = driveAccessWords({ ...drive, available: driveViewerAvailable, allowed, away, insecure: needsSecurePairing(session) });

  return (
    <Group title="On this phone">
      <Row label="Open Google Drive without the PC" hint={hint} tone={warn ? "warn" : undefined}>
        {pairAgain ? <TextButton label="Pair again" accessibilityLabel="Pair this phone again" onPress={() => router.push("/pair-again")} /> : null}
        {drive.held && away ? <TextButton label="Refresh" accessibilityLabel="Read Google Drive again" onPress={() => void listDrive(true)} /> : null}
      </Row>
    </Group>
  );
}
