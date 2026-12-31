/** Changing something on the PC, now or, while it is away, as soon as it is back (ADR-60). */
import { useCallback } from "react";
import type { PhonePermission } from "@grabberx/shared/lib/mobile-actions";
import type { QueuedChange } from "@grabberx/shared/lib/queued-changes";
import { whyNotQueued } from "../core/runs";
import { useLibrary } from "./library-context";
import { queueChange, supersede } from "./pc-queue";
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
