import { useCallback, useState } from "react";
import { formatCount } from "@grabberx/shared/lib/format";
import { phoneForbiddenMessage } from "@grabberx/shared/lib/mobile-actions";
import { downloadName } from "@grabberx/shared/lib/smooth-cache";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { deleteFiles, restoreFiles } from "../core/api";
import { counted } from "../core/look";
import { deletePlan, deleteWords, isPhoneOnly, phoneCopyOf } from "../core/phone-files";
import { deletePhoneFiles } from "../../modules/phone-downloads";
import { isWholeHere } from "../state/keep";
import { saveSmoothedToGallery, saveToGallery, shareFile } from "../state/storage";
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
  /** Why each action can't be done with these files now; null when it can. What this phone has itself needs no PC. */
  const blockedFor = (files: readonly OfflineIndexFile[]) => {
    const here = files.length > 0 && files.every((file) => phoneCopyOf(file.id));
    const onlyHere = files.length > 0 && files.every((file) => isPhoneOnly(file.id));
    return {
      transfer: away && !(files.length > 0 && files.every(isWholeHere)) ? NEEDS_PC : null,
      favorite: away ? NEEDS_PC : onlyHere ? "Favorites are kept on the PC. It can be one once the file is there." : access.canFavorite ? null : phoneForbiddenMessage("canFavorite"),
      remove: away ? (here ? null : NEEDS_PC) : onlyHere || access.canManageFiles ? null : phoneForbiddenMessage("canManageFiles"),
    };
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

  /** The PC's smoothed copy of a video, as a file of the phone's own, as the PC's own Download smoothed video does. */
  const saveSmoothed = useCallback(
    async (file: OfflineIndexFile, id: string) => {
      if (!session || busy) return;
      setBusy(true);
      say("Saving the smoothed video to your phone…");
      try {
        // The video's own name with "_smooth"; the PC's list of processed videos names it with what made it.
        const problem = await saveSmoothedToGallery(session, downloadName(file.filename, "smooth"), id);
        if (problem) say(problem, true);
        else say("Saved the smoothed video to your phone's photos.");
      } catch (error) {
        say(`Couldn't save the smoothed video. ${error instanceof Error ? error.message.split("\n")[0]!.slice(0, 120) : ""}`, true);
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
      say(isWholeHere(file) ? "Getting the file ready…" : "Getting the file from your PC…");
      try {
        await shareFile(session, file);
        clear();
      } catch (error) {
        console.warn("Couldn't share.", error);
        say(isWholeHere(file) ? "Couldn't share that file." : "Couldn't share that file. Check that your PC is reachable.", true);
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

  /** Takes the stars off posts of any accounts (post keys by account), with a way to put them back. */
  const unfavorite = useCallback(
    async (posts: ReadonlyMap<string, readonly string[]>) => {
      // Asked all at once, so the tiles go together and not account by account.
      const change = (accounts: ReadonlyMap<string, readonly string[]>, on: boolean) =>
        Promise.all([...accounts].map(([account, keys]) => setFavorite(account, keys, on).then(() => null, (error: unknown) => ({ account, error }))));
      const failed = (await change(posts, false)).filter((result) => result !== null);
      const done = new Map([...posts].filter(([account]) => !failed.some((result) => result.account === account)));
      const removed = [...done.values()].reduce((sum, keys) => sum + keys.length, 0);
      const reason = failed[0] && (failed[0].error instanceof Error ? failed[0].error.message : "Favorites couldn't be saved.");
      if (removed === 0) {
        if (reason) say(reason, true);
        return;
      }
      say(`Removed ${counted(removed, "favorite")}.${reason ? ` ${reason}` : ""}`, Boolean(reason), {
        label: "Undo",
        onPress: () =>
          void change(done, true).then((results) => {
            const problem = results.find((result) => result !== null)?.error;
            if (problem) say(problem instanceof Error ? problem.message : "Favorites couldn't be saved.", true);
            else say(`Brought back ${counted(removed, "favorite")}.`);
          }),
      });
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

  /**
   * Asks first. `onDeleted` gets the ids of the files that went. The files may be in several accounts, as the
   * spares of a duplicate are; each account's go to the PC in their own requests.
   */
  const removeAll = useCallback(
    (files: readonly OfflineIndexFile[], onDeleted: (ids: Set<string>) => void) => {
      if (!session || files.length === 0) return;
      const plan = deletePlan(files, away);
      const pathOf = (file: OfflineIndexFile) => file.id.slice(file.account.length + 1);
      /** This phone's own originals. Those the PC has too go only once the PC's are gone. */
      const removeHere = (from: readonly OfflineIndexFile[]) => deletePhoneFiles(from.map((file) => [file.account, pathOf(file)]));
      const runHere = async () => {
        setBusy(true);
        try {
          const gone = await removeHere(plan.onPhone);
          onDeleted(new Set(plan.onPhone.map((file) => file.id)));
          say(`Deleted ${count(gone)} from this phone.`);
        } catch (error) {
          say(error instanceof Error ? error.message : "Those files couldn't be deleted.", true);
        } finally {
          setBusy(false);
        }
      };
      const run = async () => {
        setBusy(true);
        say("Deleting…");
        const byAccount = new Map<string, string[]>();
        for (const file of plan.onPc) byAccount.set(file.account, [...(byAccount.get(file.account) ?? []), pathOf(file)]);
        const gone = new Set<string>();
        const undone: [string, string[]][] = [];
        let failed = 0;
        let error: string | null = null;
        let folderRemoved = false;
        for (const [account, paths] of byAccount) {
          const result = await deleteFiles(session, account, paths);
          for (const path of result.deleted) gone.add(`${account}/${path}`);
          if (result.deleted.length > 0) undone.push([account, result.deleted]);
          failed += result.failed;
          error ??= result.error;
          folderRemoved ||= result.folderRemoved;
        }
        setBusy(false);
        const here = plan.onPhone.filter((file) => gone.has(file.id) || isPhoneOnly(file.id));
        if (here.length > 0) await removeHere(here).catch((problem) => console.warn("Couldn't delete the phone's copies.", problem));
        for (const file of here) gone.add(file.id);
        if (gone.size > 0) {
          removeFiles(files.filter((file) => gone.has(file.id)));
          onDeleted(gone);
        }
        const deleted = undone.reduce((sum, [, paths]) => sum + paths.length, 0);
        if (failed > 0) {
          say(error ?? `${count(failed)} couldn't be deleted. Close anything using them on the PC and try again.`, true);
        } else {
          say(`Moved ${count(deleted)}${folderRemoved ? " and the empty folder" : ""} to the Recycle Bin on the PC.`, false, {
            label: "Undo",
            onPress: () => void (async () => {
              for (const [account, paths] of undone) await undo(account, paths);
            })(),
          });
        }
      };
      const one = files.length === 1;
      confirm({
        title: one ? "Delete this file?" : `Delete ${count(files.length)}?`,
        body: deleteWords(plan, away),
        action: "Delete",
        onConfirm: () => void (plan.onPc.length > 0 ? run() : runHere()),
      });
    },
    [session, away, say, removeFiles, undo],
  );

  /** The files of one account, as the grid and the viewer delete them. */
  const remove = useCallback(
    (_account: string, files: readonly OfflineIndexFile[], onDeleted: (ids: Set<string>) => void) => removeAll(files, onDeleted),
    [removeAll],
  );

  return { message, busy, say, blockedFor, save, saveSmoothed, share, favorite, unfavorite, remove, removeAll };
}

export type FileActions = ReturnType<typeof useFileActions>;
