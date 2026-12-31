/** Changing something on the PC, now or, while it is away, as soon as it is back (ADR-60). */
import { useCallback } from "react";
import type { PhonePermission } from "@grabberx/shared/lib/mobile-actions";
import { ownFolderProblem } from "@grabberx/shared/lib/own-files";
import type { QueuedChange } from "@grabberx/shared/lib/queued-changes";
import { whyNotQueued } from "../core/runs";
import { useLibrary } from "./library-context";
import { queueChange, queueNow, supersede } from "./pc-queue";
import type { useAct } from "./use-pc";
import type { ActionDone, Session } from "../core/api";
import type { Message } from "../ui/bars";

export const TOLD_LATER = "Your PC is told when it's back.";

export function useChange() {
  const { access, prefs, problem } = useLibrary();
  const away = problem?.kind === "unreachable";
  const { mayDo } = prefs;
  const whyNotChange = useCallback((permission: PhonePermission) => whyNotQueued(away, access, mayDo, permission), [away, access, mayDo]);
  return { away, whyNotChange };
}

/** Renames a folder once the PC is back. Everything on this phone goes by its old name until then, and shows the new one. */
export function queueRename(pc: ReturnType<typeof useAct>, folder: string, typed: string, folders: readonly string[]): void {
  const to = typed.trim();
  const problem = to === "" ? "Type a name." : ownFolderProblem(to);
  const taken = folders.some((other) => other.toLowerCase() === to.toLowerCase() && other.toLowerCase() !== folder.toLowerCase()) || queueNow().some(({ change }) => change.action === "account.rename" && change.account !== folder && change.to.toLowerCase() === to.toLowerCase());
  if (problem ?? taken) return pc.say(problem ?? `There is a folder called ${to} already.`, true);
  const undo = queueChange({ action: "account.rename", account: folder, to });
  if (to === folder) pc.say(`${folder} keeps its name.`);
  else pc.say(`Renamed ${folder} to ${to}. ${TOLD_LATER}`, false, { label: "Undo", onPress: undo });
}

/** Does `now` with the PC there, and otherwise queues `later`. What waited about the same is older than either. */
export async function changeOrQueue(
  pc: ReturnType<typeof useAct>,
  { name, now, later, done, queued }: { name: string; now: (session: Session) => Promise<ActionDone>; later: QueuedChange; done: (answer: ActionDone) => string | Message | null; queued: string },
): Promise<ActionDone | null> {
  if (pc.away) {
    queueChange(later);
    pc.say(`${queued} ${TOLD_LATER}`);
    return null;
  }
  const answer = await pc.perform(name, now, done);
  if (answer) supersede((change) => change.action === later.action && "account" in change && "account" in later && change.account.toLowerCase() === later.account.toLowerCase());
  return answer;
}
