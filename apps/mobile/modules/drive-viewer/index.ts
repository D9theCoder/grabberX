import { requireOptionalNativeModule } from "expo";
import type { NativeDrivePage } from "../../src/core/drive-files";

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

/** `everything` also drops this phone's own key pair, which the PC knows it by: for unpairing. */
export const forgetDriveGrant = async (everything: boolean) => void (await native?.forget(everything));
