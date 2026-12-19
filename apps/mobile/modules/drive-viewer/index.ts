import { requireOptionalNativeModule } from "expo";
import type { NativeDriveChanges, NativeDrivePage, NativeDriveStart } from "../../src/core/drive-files";

/** What this phone holds to read Google Drive by itself. The sign-in and the keys stay on the native side. */
export interface DriveGrantState {
  id: string;
  rootFolderId: string;
  /** `account/path` of files deleted on the PC, whose copies on Drive stay out of sight. */
  hidden: string[];
  expired: boolean;
}

interface Native {
  supported(): boolean;
  authority(): string;
  state(): Promise<string | null>;
  publicKey(): Promise<string>;
  accept(ephemeral: string, nonce: string, data: string): Promise<string | null>;
  forget(everything: boolean): Promise<void>;
  list(pageToken: string | null): Promise<string>;
  /** Absent in a build from before them. */
  startToken?(): Promise<string>;
  changes?(pageToken: string): Promise<string>;
  /** Absent in a build from before it. */
  prefetch?(uris: string[]): Promise<void>;
  unmetered?(): boolean;
}

// Absent anywhere but in the Android build, and in an app built before this module.
const native = requireOptionalNativeModule<Native>("GrabberxDrive");

/** Whether this phone can read Google Drive by itself: Android 8 or later. */
export const driveViewerAvailable = native?.supported() === true;

export const driveAuthority = driveViewerAvailable ? native!.authority() : "";

const parse = (text: string | null | undefined) => (text ? (JSON.parse(text) as DriveGrantState) : null);

export const readDriveGrant = async () => parse(await native?.state());
export const drivePublicKey = () => native!.publicKey();
export const acceptDriveGrant = async (sealed: { ephemeral: string; nonce: string; data: string }) =>
  parse(await native!.accept(sealed.ephemeral, sealed.nonce, sealed.data));
export const listDrivePage = async (pageToken: string | null) => JSON.parse(await native!.list(pageToken)) as NativeDrivePage;

/** Whether this build can read only what changed on Drive. */
export const driveChangesAvailable = () => typeof native?.changes === "function" && typeof native?.startToken === "function";
export const driveStartToken = async () => JSON.parse(await native!.startToken!()) as NativeDriveStart;
export const driveChangesPage = async (pageToken: string) => JSON.parse(await native!.changes!(pageToken)) as NativeDriveChanges;

/** Previews to fetch ahead, in order, in place of the last list asked for. */
export const prefetchDriveThumbs = async (uris: string[]) => {
  if (driveViewerAvailable && native?.prefetch) await native.prefetch(uris).catch(() => {});
};

/** Whether the phone is on a network that costs nothing by the megabyte, as Wi-Fi usually doesn't. */
export const onUnmeteredNetwork = (): boolean => (driveViewerAvailable && native?.unmetered ? native.unmetered() : false);

/** `everything` also drops this phone's own key pair, which the PC knows it by: for unpairing. */
export const forgetDriveGrant = async (everything: boolean) => void (await native?.forget(everything));
