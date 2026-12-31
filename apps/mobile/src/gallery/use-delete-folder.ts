import { useCallback, useEffect, useRef } from "react";
import { useFocusEffect } from "expo-router";
import { formatBytes } from "@grabberx/shared/lib/format";
import { act } from "../core/api";
import { filesByAccount } from "../core/library";
import { counted } from "../core/look";
import { allHere, deletePlan, deleteWords, isPhoneOnly, phoneCopyOf } from "../core/phone-files";
import { deletePhoneFiles } from "../../modules/phone-downloads";
import { useLibrary } from "../state/library-context";
import { useChange } from "../state/use-change";
import type { useAct } from "../state/use-pc";
import type { Message } from "../ui/bars";
import { confirm } from "../ui/overlays";

type Pc = ReturnType<typeof useAct>;

/** The folder an album page deleted as it closed, for the Library behind it to say so and offer Undo. */
let justDeleted: string | null = null;
/** The same for one that waits for the PC. */
let justQueued: { folder: string; undo: () => void } | null = null;
const queuedWords = (folder: string) => `Deleted ${folder} here. Your PC moves it to its Recycle Bin when it's back.`;

/** What to say about a deleted folder, with an Undo that reports through the same screen. */
function useDeletedMessage({ perform }: Pc): (folder: string) => Message {
  const { changed } = useLibrary();
  return useCallback(
    (folder) => ({
      text: `Moved ${folder} to the Recycle Bin on the PC.`,
      action: {
        label: "Undo",
        onPress: () =>
          void perform(
            "restore",
            (session) => act(session, { action: "account.restore", account: folder }),
            () => `Brought back ${folder}.`,
          ).then((done) => (done ? changed() : undefined)).catch(() => {}),
      },
    }),
    [perform, changed],
  );
}

/** For the Library: says what an album page that closed with its folder could no longer say. */
export function useDeletedFolderNotice(pc: Pc): void {
  const messageOf = useDeletedMessage(pc);
  const latest = useRef({ messageOf, say: pc.say });
  useEffect(() => {
    latest.current = { messageOf, say: pc.say };
  });
  useFocusEffect(
    useCallback(() => {
      const queued = justQueued;
      justQueued = null;
      if (queued) latest.current.say(queuedWords(queued.folder), false, { label: "Undo", onPress: queued.undo });
      const folder = justDeleted;
      justDeleted = null;
      if (folder === null) return;
      const message = latest.current.messageOf(folder);
      latest.current.say(message.text, false, message.action);
    }, []),
  );
}

/**
 * Asks, then moves an account's whole folder to the PC's Recycle Bin. `leave` closes a screen that showed the folder;
 * the Library then says what happened.
 */
export function useDeleteFolder(pc: Pc, { leave, onDeleted }: { leave?: () => void; onDeleted?: () => void }) {
  const { listing, changed, isOnPc, deleteFolderLater } = useLibrary();
  const { whyNotChange } = useChange();
  const messageOf = useDeletedMessage(pc);

  return (folder: string) => {
    const files = (listing && filesByAccount(listing).get(folder)) ?? [];
    const bytes = files.reduce((sum, file) => sum + file.size, 0);
    const own = files.filter((file) => phoneCopyOf(file.id));
    const unsent = own.filter((file) => isPhoneOnly(file.id)).length;
    const deleteOwn = () => deletePhoneFiles(own.map((file) => [folder, file.id.slice(folder.length + 1)]));
    // Nothing of it is on the PC, or the PC is away and every file has a copy here: then only this phone's copies go.
    const nowhereElse = files.length > 0 && unsent === files.length;
    const later = pc.away && !nowhereElse && whyNotChange("canManageFiles") === null && files.some((file) => isOnPc(file.id));
    if (later) {
      confirm({
        title: `Delete ${folder}?`,
        body: `${counted(files.length, "file")} (${formatBytes(bytes)}) and the download history in the folder go to the Recycle Bin on the PC as soon as it's back. If files came or changed there by then, it asks first.${unsent > 0 ? ` ${counted(unsent, "file")} only on this phone can't be brought back once that is done.` : ""}`,
        action: "Delete folder",
        onConfirm: () => {
          const undo = deleteFolderLater(folder);
          if (leave) {
            justQueued = { folder, undo };
            leave();
          } else pc.say(queuedWords(folder), false, { label: "Undo", onPress: undo });
          onDeleted?.();
        },
      });
      return;
    }
    if (nowhereElse || (pc.away && allHere(files))) {
      confirm({
        title: `Delete ${folder}?`,
        body: nowhereElse
          ? `${counted(files.length, "file")} (${formatBytes(bytes)}) ${files.length === 1 ? "is" : "are"} only on this phone, so ${files.length === 1 ? "it is" : "they are"} deleted for good.`
          : deleteWords(deletePlan(files, false), { reachesPc: false, later: false }),
        action: "Delete folder",
        onConfirm: () =>
          void pc
            .perform("delete", deleteOwn, () => (leave && nowhereElse ? null : nowhereElse ? `Deleted ${folder} from this phone.` : `Deleted this phone's copies of ${folder}. Your PC keeps its own.`))
            .then((done) => {
              if (done !== null && nowhereElse) leave?.();
            }),
      });
      return;
    }
    const run = async () => {
      const done = await pc.perform(
        "delete",
        (session) => act(session, { action: "account.delete", account: folder }),
        () => (leave ? null : messageOf(folder)),
      );
      if (!done) return;
      if (own.length > 0) await deleteOwn().catch((error) => console.warn("Couldn't delete the phone's copies.", error));
      if (leave) {
        justDeleted = folder;
        leave();
      }
      onDeleted?.();
      await changed().catch(() => {});
    };
    confirm({
      title: `Delete ${folder}?`,
      body: `${counted(files.length, "file")} (${formatBytes(bytes)}) and the download history in the folder go to the Recycle Bin on the PC.${unsent > 0 ? ` ${counted(unsent, "file")} only on this phone can't be brought back.` : ""} If you download this account again, it starts from the beginning.`,
      action: "Delete folder",
      onConfirm: () => void run(),
    });
  };
}
