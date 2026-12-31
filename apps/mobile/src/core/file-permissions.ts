/** What can be done with some files right now, with the PC there or with Google Drive in its place. */
import { NO_PHONE_ACCESS, phoneForbiddenMessage } from "@grabberx/shared/lib/mobile-actions";
import type { PhoneAccess, PhonePermission } from "@grabberx/shared/lib/mobile-actions";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { driveCopyOf } from "./drive-files";
import { isPhoneOnly, phoneCopyOf } from "./phone-files";
import { whyNotQueued } from "./runs";

export const NEEDS_PC = "That needs your PC, and it can't be reached right now.";

const DRIVE_ONLY = "Some of these are only on Google Drive as far as this phone knows. Delete them once your PC can be reached.";

export interface Blocked {
  /** Save to phone and Share. */
  transfer: string | null;
  favorite: string | null;
  remove: string | null;
}

interface Situation {
  /** The PC didn't answer the last time it was asked. */
  unreachable: boolean;
  /** The phone goes by itself: then favorites wait on the phone until the PC answers. */
  away: boolean;
  access: Pick<PhoneAccess, "canFavorite" | "canManageFiles">;
  /** What the PC allowed the last time it answered, for while it is away; null when it never has. */
  lastAccess?: Pick<PhoneAccess, "canFavorite"> | null;
  /** All the PC allowed then; null when it never said. */
  mayDo?: readonly PhonePermission[] | null;
  /** Whether the PC has the file, by what it told last. */
  isOnPc: (id: string) => boolean;
  /** Whether the file itself is on this phone. */
  isWholeHere: (file: OfflineIndexFile) => boolean;
}

/** Why each action can't be done with these files now; null when it can. What this phone has itself needs no PC. */
export function blockedActions(files: readonly OfflineIndexFile[], { unreachable, away, access, lastAccess = null, mayDo = null, isOnPc, isWholeHere }: Situation): Blocked {
  const every = (test: (file: OfflineIndexFile) => boolean) => files.length > 0 && files.every(test);
  const onlyHere = every((file) => isPhoneOnly(file.id));
  const readable = () => every((file) => isWholeHere(file) || driveCopyOf(file.id) !== null);
  const favorite = () => {
    // Checked away too: a star the PC will refuse would only vanish once it answers.
    if (onlyHere) return "Favorites are kept on the PC. It can be one once the file is there.";
    if (away) return lastAccess && !lastAccess.canFavorite ? phoneForbiddenMessage("canFavorite") : null;
    return access.canFavorite ? null : phoneForbiddenMessage("canFavorite");
  };
  const remove = () => {
    if (unreachable) {
      // What only this phone has goes now. The rest waits for the PC, which has to have it.
      if (every((file) => phoneCopyOf(file.id) !== null)) return null;
      return every((file) => isPhoneOnly(file.id) || isOnPc(file.id)) ? whyNotQueued(true, NO_PHONE_ACCESS, mayDo, "canManageFiles") : DRIVE_ONLY;
    }
    return onlyHere || access.canManageFiles ? null : phoneForbiddenMessage("canManageFiles");
  };
  return { transfer: unreachable && files.length > 0 && !readable() ? NEEDS_PC : null, favorite: favorite(), remove: remove() };
}
