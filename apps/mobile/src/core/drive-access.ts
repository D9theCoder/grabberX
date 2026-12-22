/** Whether this phone can open Google Drive without the PC, in words, and what puts it right when it can't (ADR-37). */
import type { DriveProblem } from "./drive-files";

export interface DriveAccess {
  /** Android 8 or later, in a build that has the module. */
  available: boolean;
  held: boolean;
  problem: DriveProblem | null;
  /** Something there is encrypted with a key this phone doesn't have. */
  locked?: boolean;
  /** The PC's own words for why it gave no access, known only until the app closes. */
  refused: string | null;
  /** The phone's switch on the PC. Only the PC can tell, so it says nothing while `away`. */
  allowed: boolean;
  away: boolean;
  /** Paired over plain HTTP, which the PC gives no Drive access whatever the switch says (ADR-18). */
  insecure: boolean;
}

const SWITCH = "“Can view Google Drive away from the PC”";

const EXPIRED = "Google's sign-in expired. Sign in again on the PC, in Settings → Drive.";
const LOCKED =
  "Some of what is on Google Drive is encrypted with a key this phone doesn't have yet. It gets the key when grabberX is open here with the PC in reach.";

/**
 * Why a file, or the whole library, isn't here from Google Drive while the PC is away, when that may still change or is
 * no fault of the PC being away. Null when Drive has been read whole, or this phone has no access to it.
 */
export function driveWaitWords(drive: {
  held: boolean;
  files: readonly unknown[] | null;
  partial: boolean;
  listing: boolean;
  problem: DriveProblem | null;
  locked: boolean;
}): string | null {
  if (!drive.held) return null;
  if (drive.problem === "expired") return EXPIRED;
  if (drive.files === null || drive.partial) {
    if (drive.problem && !drive.listing) return "Google Drive couldn't be read just now. grabberX tries again by itself.";
    return "Reading what is on Google Drive…";
  }
  return drive.locked ? LOCKED : null;
}

export interface DriveAccessWords {
  hint: string;
  warn: boolean;
  /** Only pairing again helps. */
  pairAgain: boolean;
}

export function driveAccessWords({ available, held, problem, refused, locked, allowed, away, insecure }: DriveAccess): DriveAccessWords {
  const plain = (hint: string): DriveAccessWords => ({ hint, warn: false, pairAgain: false });
  if (!available) return plain("This needs Android 8 or later and the newest grabberX.");
  if (held) {
    if (problem === "expired") return { ...plain(EXPIRED), warn: true };
    if (problem && away) return plain("Google Drive couldn't be read just now.");
    if (locked) return plain(LOCKED);
    return plain("On. When the PC can't be reached, photos and videos open from Google Drive.");
  }
  if (insecure) {
    return {
      hint: `Off, because this phone was paired before grabberX used a secure connection. Pair it again, then turn on ${SWITCH} for it on the PC, in Settings → Phones.`,
      warn: true,
      pairAgain: true,
    };
  }
  if (refused) return plain(refused);
  if (away) return plain(`This phone has no access yet. Turn on ${SWITCH} for it on the PC, in Settings → Phones, then open grabberX here while the PC is in reach.`);
  if (allowed) return plain("Waiting for the PC to send the access.");
  return plain(`Off. Turn on ${SWITCH} for this phone on the PC, in Settings → Phones.`);
}
