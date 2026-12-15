import { useCallback, useState } from "react";
import { formatCount } from "@grabberx/shared/lib/format";
import { phoneForbiddenMessage } from "@grabberx/shared/lib/mobile-actions";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { deleteFiles, restoreFiles } from "../core/api";
import { counted } from "../core/look";
import { saveToGallery, shareFile } from "../state/storage";
import { useLibrary } from "../state/library-context";
import { confirm } from "../ui/overlays";
import { useMessage } from "../ui/bars";

const NEEDS_PC = "That needs your PC, and it can't be reached right now.";
const count = (n: number) => counted(n, "file");

/** Save, share, favorite and delete, for the grid's selection and the viewer, with one place that says how it went. */
export function useFileActions() {
  const { session, access, problem, setFavorite, removeFiles, changed } = useLibrary();
  const [busy, setBusy] = useState(false);
  const { message, say, clear } = useMessage(busy);

  const away = problem?.kind === "unreachable";
  /** Why each action can't be done now; null when it can. */
  const blocked = {
    transfer: away ? NEEDS_PC : null,
    favorite: away ? NEEDS_PC : access.canFavorite ? null : phoneForbiddenMessage("canFavorite"),
    remove: away ? NEEDS_PC : access.canManageFiles ? null : phoneForbiddenMessage("canManageFiles"),
  };

  const save = useCallback(
    async (files: readonly OfflineIndexFile[]) => {
      if (!session || busy || files.length === 0) return;
      setBusy(true);
      try {
        const result = await saveToGallery(session, files, (done) =>
          say(files.length === 1 ? "Saving to your phone…" : `Saving ${formatCount(done + 1)} of ${formatCount(files.length)}…`),
        );
        if (result.problem) say(result.saved > 0 ? `Saved ${count(result.saved)}. ${result.problem}` : result.problem, true);
        else say(`Saved ${count(result.saved)} to your phone's photos.`);
      } catch (error) {
        say(`Couldn't save to this phone. ${error instanceof Error ? error.message : ""}`, true);
      } finally {
        setBusy(false);
      }
    },
    [session, busy, say],
  );

  const share = useCallback(
    async (file: OfflineIndexFile) => {
      if (!session || busy) return;
      setBusy(true);
      say("Getting the file from your PC…");
      try {
        await shareFile(session, file);
        clear();
      } catch (error) {
        console.warn("Couldn't share.", error);
        say("Couldn't share that file. Check that your PC is reachable.", true);
      } finally {
        setBusy(false);
      }
    },
    [session, busy, say, clear],
  );

  const favorite = useCallback(
    async (account: string, keys: readonly string[], on: boolean) => {
      try {
        await setFavorite(account, keys, on);
      } catch (error) {
        say(error instanceof Error ? error.message : "Favorites couldn't be saved.", true);
      }
    },
    [setFavorite, say],
  );

  /** Brings files that were just deleted back from the PC's Recycle Bin, and reads the list again to show them. */
  const undo = useCallback(
    async (account: string, paths: readonly string[]) => {
      if (!session || paths.length === 0) return;
      setBusy(true);
      say("Bringing them back…");
      const result = await restoreFiles(session, account, paths);
      setBusy(false);
      if (result.restored.length > 0) await changed().catch(() => {});
      if (result.failed > 0) {
        say(
          result.error ??
            `${count(result.failed)} couldn't be brought back. Restore ${result.failed === 1 ? "it" : "them"} from the Recycle Bin on the PC.`,
          true,
        );
      } else {
        say(`Brought back ${count(result.restored.length)}.`);
      }
    },
    [session, say, changed],
  );

  /** Asks first. `onDeleted` gets the ids of the files that went. */
  const remove = useCallback(
    (account: string, files: readonly OfflineIndexFile[], onDeleted: (ids: Set<string>) => void) => {
      if (!session || files.length === 0) return;
      const run = async () => {
        setBusy(true);
        say("Deleting…");
        const paths = files.map((file) => file.id.slice(account.length + 1));
        const result = await deleteFiles(session, account, paths);
        setBusy(false);
        const gone = new Set(result.deleted.map((path) => `${account}/${path}`));
        if (gone.size > 0) {
          removeFiles(files.filter((file) => gone.has(file.id)));
          onDeleted(gone);
        }
        if (result.failed > 0) {
          say(result.error ?? `${count(result.failed)} couldn't be deleted. Close anything using them on the PC and try again.`, true);
        } else {
          say(`Moved ${count(gone.size)}${result.folderRemoved ? " and the empty folder" : ""} to the Recycle Bin on the PC.`, false, {
            label: "Undo",
            onPress: () => void undo(account, result.deleted),
          });
        }
      };
      const one = files.length === 1;
      confirm({
        title: one ? "Delete this file?" : `Delete ${count(files.length)}?`,
        body: one
          ? "It goes to the Recycle Bin on the PC, so you can restore it there. A later update won't download it again."
          : "They go to the Recycle Bin on the PC, so you can restore them there. A later update won't download them again.",
        action: "Delete",
        onConfirm: () => void run(),
      });
    },
    [session, say, removeFiles, undo],
  );

  return { message, busy, say, blocked, save, share, favorite, remove };
}

export type FileActions = ReturnType<typeof useFileActions>;
