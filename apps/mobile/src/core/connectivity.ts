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

const onOffline = (path: string) => path === "/offline" || path.startsWith("/offline/");

/**
 * Where to go now, or null to stay. Going offline moves to Offline once, so the other tabs can still be opened after
 * it; Download has nothing to offer then, and Offline nothing once the connection is back. `shared`: another app shared
 * a link, which Download holds or is about to. It stays in front, as its download waits for the internet by itself.
 */
export function offlineMove({ offline, was, path, shared = false }: { offline: boolean; was: boolean; path: string; shared?: boolean }): "/offline" | "/" | null {
  if (!offline) return onOffline(path) ? "/" : null;
  if (onOffline(path) || shared) return null;
  return !was || path === "/download" ? "/offline" : null;
}
