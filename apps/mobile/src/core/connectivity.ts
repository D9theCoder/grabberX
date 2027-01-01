/** What "offline" means for the app, and where it takes the person when that changes. */
import type { DriveProblem } from "./drive-files";

export interface Reach {
  /** Whether Android says the internet works; null where the app's native code can't tell. */
  online: boolean | null;
  /** The PC didn't answer the last time it was asked. */
  unreachable: boolean;
  driveProblem: DriveProblem | null;
}

/**
 * Neither the PC nor the internet can be reached, so only what is saved on this phone opens. A PC that answers over a
 * Wi-Fi without internet keeps the app online.
 */
export function isAppOffline({ online, unreachable, driveProblem }: Reach): boolean {
  if (!unreachable) return false;
  return online === null ? driveProblem === "offline" : !online;
}

/** Whether Google Drive may be asked for anything. A phone that can't tell whether it is online still tries. */
export const canAskDrive = (reach: Reach): boolean => reach.online !== false && !isAppOffline(reach);

/**
 * Where to go now, or null to stay. The Library turns its Offline tag on as the connection goes, and off as it comes back.
 * Every other page stays where the person is. `shared`: another app shared a link, which is on its way to Download.
 */
export function offlineMove({ offline, was, path, shared = false }: { offline: boolean; was: boolean; path: string; shared?: boolean }): "/offline" | "/" | null {
  if (offline === was || shared) return null;
  if (offline) return path === "/" ? "/offline" : null;
  return path === "/offline" ? "/" : null;
}
