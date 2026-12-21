/** Whether this phone can open Google Drive without the PC, in words, and what puts it right when it can't (ADR-37). */
import type { DriveProblem } from "./drive-files";

export interface DriveAccess {
  /** Android 8 or later, in a build that has the module. */
  available: boolean;
  held: boolean;
  problem: DriveProblem | null;
  /** The PC's own words for why it gave no access, known only until the app closes. */
  refused: string | null;
  /** The phone's switch on the PC. Only the PC can tell, so it says nothing while `away`. */
  allowed: boolean;
  away: boolean;
  /** Paired over plain HTTP, which the PC gives no Drive access whatever the switch says (ADR-18). */
  insecure: boolean;
}

const SWITCH = "“Can view Google Drive away from the PC”";

export interface DriveAccessWords {
  hint: string;
  warn: boolean;
  /** Only pairing again helps. */
  pairAgain: boolean;
}

export function driveAccessWords({ available, held, problem, refused, allowed, away, insecure }: DriveAccess): DriveAccessWords {
  const plain = (hint: string): DriveAccessWords => ({ hint, warn: false, pairAgain: false });
  if (!available) return plain("This needs Android 8 or later and the newest grabberX.");
  if (held) {
    if (problem === "expired") return { ...plain("Google's sign-in expired. Sign in again on the PC, in Settings → Drive."), warn: true };
    if (problem && away) return plain("Google Drive couldn't be read just now.");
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
