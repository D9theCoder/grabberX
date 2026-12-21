import { cachesCopies } from "../../modules/smooth-motion";
import type { Session } from "../core/api";
import { cacheHint, cacheLabel, sideOf } from "../core/smooth-copies";
import type { CachedCopy, CopyState } from "../core/smooth-copies";
import { cacheSmoothed, cancelSmoothed, copyStateOf, dropSmoothed } from "../state/smooth-copies";
import { SaveIcon } from "../ui/icons";
import { KeepIcon } from "../ui/menu-icons";
import { confirm, SheetRow } from "../ui/overlays";

const reason = (error: unknown) => (error instanceof Error ? error.message.split("\n")[0]!.slice(0, 160) : "");

/** What pressing a smoothed video's cache button does: cache it, stop caching it, or take it off this phone. */
export function toggleCached(session: Session, copy: CachedCopy, say: (text: string, danger?: boolean) => void): void {
  const { kind } = copyStateOf(copy.id);
  if (kind === "caching") return cancelSmoothed(copy.id);
  if (kind === "cached") {
    confirm({
      title: "Remove this cached video?",
      body:
        sideOf(copy.id) === "phone"
          ? "This phone made it, so this is its only copy. It isn't saved again by itself, and the video is smoothed as it plays."
          : "It is removed from this phone only. Your PC keeps it, and it then plays only while your PC can be reached.",
      action: "Remove",
      onConfirm: () => void dropSmoothed(copy.id).catch((error) => say(`Couldn't remove the cached video. ${reason(error)}`, true)),
    });
    return;
  }
  void cacheSmoothed(session, copy).then(
    (done) => done && say("Cached on this phone. It plays without your PC."),
    (error) => say(`Couldn't cache the smoothed video. ${reason(error)}`, true),
  );
}

/** The two ways to have a smoothed video on this phone, for a player's menu. Not a component: a menu counts its rows. */
export function smoothedRows({ state, busy, onCache, onSave }: { state: CopyState; busy: boolean; onCache: () => void; onSave: () => void }) {
  return (
    <>
      {cachesCopies ? <SheetRow label={cacheLabel(state)} hint={cacheHint(state)} icon={KeepIcon} onPress={onCache} /> : null}
      <SheetRow label="Save to Photos" hint="A copy for other apps, in this phone's gallery." icon={SaveIcon} disabled={busy} onPress={onSave} />
    </>
  );
}
