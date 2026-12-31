/** Set account from the phone. The PC's rules are in `server/set-account.ts` (ADR-49). */
import type { PhoneAccess, PhonePermission } from "@grabberx/shared/lib/mobile-actions";
import type { TypedAccount } from "@grabberx/shared/lib/own-files";
import { accountSetMessage } from "@grabberx/shared/lib/set-account";
import { act } from "./api";
import type { Fetch, Session } from "./api";
import { whyNotQueued } from "./runs";

/** Why it can't be set now; null when it can, also while the PC is away: then it is told later. An album only this phone has isn't on the PC yet. */
export const whyNotSet = (away: boolean, access: PhoneAccess, mayDo: readonly PhonePermission[] | null, onlyHere = false): string | null =>
  whyNotQueued(away, access, mayDo, "canManageFiles") ?? (onlyHere ? "Your PC doesn't have this folder yet." : null);

/** Tells the PC, and answers what to say about it. Rejects with the PC's reason. */
export async function setAccount(session: Session, folder: string, linked: TypedAccount, fetchImpl?: Fetch): Promise<string> {
  const done = await act(session, { action: "account.set", account: folder, linked }, fetchImpl);
  return accountSetMessage(done.folder ?? folder, done.linked ?? linked, done.reads === "all");
}
