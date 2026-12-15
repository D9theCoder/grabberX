import { useCallback, useEffect, useRef } from "react";
import { useFocusEffect } from "expo-router";
import { formatBytes } from "@grabberx/shared/lib/format";
import { act } from "../core/api";
import { filesByAccount } from "../core/library";
import { counted } from "../core/look";
import { useLibrary } from "../state/library-context";
import type { useAct } from "../state/use-pc";
import type { Message } from "../ui/bars";
import { confirm } from "../ui/overlays";

type Pc = ReturnType<typeof useAct>;

/** The folder an album page deleted as it closed, for the Library behind it to say so and offer Undo. */
let justDeleted: string | null = null;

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
  const { listing, changed } = useLibrary();
  const messageOf = useDeletedMessage(pc);

  return (folder: string) => {
    const files = (listing && filesByAccount(listing).get(folder)) ?? [];
    const bytes = files.reduce((sum, file) => sum + file.size, 0);
    const run = async () => {
      const done = await pc.perform(
        "delete",
        (session) => act(session, { action: "account.delete", account: folder }),
        () => (leave ? null : messageOf(folder)),
      );
      if (!done) return;
      if (leave) {
        justDeleted = folder;
        leave();
      }
      onDeleted?.();
      await changed().catch(() => {});
    };
    confirm({
      title: `Delete ${folder}?`,
      body: `${counted(files.length, "file")} (${formatBytes(bytes)}) and the download history in the folder go to the Recycle Bin on the PC. If you download this account again, it starts from the beginning.`,
      action: "Delete folder",
      onConfirm: () => void run(),
    });
  };
}
