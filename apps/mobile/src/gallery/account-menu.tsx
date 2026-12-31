import { useState } from "react";
import type { SiteId } from "@grabberx/shared/lib/spec";
import { act } from "../core/api";
import { keptAccountOf } from "../core/keep";
import { filesByAccount } from "../core/library";
import { allHere, isPhoneOnly } from "../core/phone-files";
import { whyNot } from "../core/runs";
import { updateOnPhone } from "../state/phone";
import { useUpdatesHere } from "../state/use-updates-here";
import type { UpdateAnswer } from "../state/phone";
import { useLibrary } from "../state/library-context";
import { useAccountRuns } from "../state/use-account-runs";
import { nameShown } from "../core/pc-queue";
import { supersede, useQueue } from "../state/pc-queue";
import { changeOrQueue, queueRename, useChange } from "../state/use-change";
import type { useAct } from "../state/use-pc";
import { openScreen } from "../ui/go";
import { SettingsIcon } from "../ui/icons";
import { AlbumIcon, BinIcon, CalendarIcon, PauseBarsIcon, ReloadIcon, RenameIcon, ResumeIcon } from "../ui/menu-icons";
import { afterClosing, Menu, SheetHeading, SheetRow } from "../ui/overlays";
import { askKeep } from "./keep-sheet";
import { AddFilesRow, KeepRows, RenameFolderSheet, SetAccountRow } from "./menus";
import { askAddFiles } from "./own-files-sheet";
import { askSetAccount } from "./set-account-sheet";
import { SplitRow, useSplitFolder } from "./split-sheet";
import { useDeleteFolder } from "./use-delete-folder";

/**
 * One account's menu, the same as the PC's right click: the list row's More button and a hold on a row or a grid cover
 * open it. `pausedOf` says whether automatic updates skip an account, or undefined while the PC hasn't said; `mixedOf`
 * which sites a folder mixes, if it does; `needsAccountOf` whether the PC has to be told whose posts it holds.
 */
export function useAccountMenu(
  pc: ReturnType<typeof useAct>,
  {
    pausedOf,
    mixedOf,
    needsAccountOf,
    onChanged,
  }: { pausedOf: (folder: string) => boolean | undefined; mixedOf: (folder: string) => readonly SiteId[] | undefined; needsAccountOf: (folder: string) => boolean; onChanged?: () => void },
) {
  const { listing, access, changed, albumRenamed, prefs, keepAccount } = useLibrary();
  const { runs, reload: reloadRuns } = useAccountRuns();
  // What the menu shows stays while it closes; only `open` changes.
  const [acting, setActing] = useState<{ folder: string; open: boolean } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);

  const { whyNotChange } = useChange();
  const queue = useQueue();
  const here = useUpdatesHere();
  const updateBlocked = here ? null : whyNot(pc.away, access, "canDownload");

  async function updateOne(folder: string) {
    if (updateBlocked) {
      pc.say(updateBlocked, true);
      return;
    }
    await pc.perform<UpdateAnswer>(
      "update",
      (session) => (here ? updateOnPhone([folder]) : act(session, { action: "account.update", account: folder })),
      (done) =>
        !here
          ? `Queued an update of ${folder}. Follow it in History.`
          : done.started === 0
            ? `This phone is updating ${folder} already.`
            : `Updating ${folder} on this phone. Follow it in History.`,
    );
    void reloadRuns();
  }

  async function setPaused(folder: string, paused: boolean) {
    await changeOrQueue(pc, {
      name: "pause",
      now: (session) => act(session, { action: "account.pause", account: folder, paused }),
      later: { action: "account.pause", account: folder, paused },
      done: () => (paused ? `Automatic updates skip ${folder} now.` : `Automatic updates include ${folder} again.`),
      queued: paused ? `Paused ${folder}.` : `Resumed ${folder}.`,
    });
    onChanged?.();
  }

  async function rename(folder: string, to: string, undoing = false) {
    if (pc.away) {
      queueRename(pc, folder, to, listing?.accounts.map((account) => account.folder) ?? []);
      return;
    }
    const done = await pc.perform(
      "rename",
      (session) => act(session, { action: "account.rename", account: folder, to }),
      (answer) => (answer.folder && !undoing ? { text: `Renamed ${folder} to ${answer.folder}.`, action: { label: "Undo", onPress: () => void rename(answer.folder!, folder, true) } } : `${to} has its old name again.`),
    );
    if (!done?.folder) return;
    supersede((change) => change.action === "account.rename" && change.account.toLowerCase() === folder.toLowerCase());
    albumRenamed(folder, done.folder);
    await changed();
    onChanged?.();
  }

  const filesOf = (folder: string) => (listing && filesByAccount(listing).get(folder)) ?? [];

  /** An album only this phone has needs no PC to go, and neither do this phone's own copies of one while the PC is away. */
  const whyNotDelete = (folder: string) => {
    const files = filesOf(folder);
    return (files.length > 0 && files.every((file) => isPhoneOnly(file.id))) || (pc.away && allHere(files)) ? null : whyNotChange("canManageFiles");
  };
  const noRename = (folder: string) => whyNotChange("canManageFiles") ?? (pc.away && filesOf(folder).length > 0 && filesOf(folder).every((file) => isPhoneOnly(file.id)) ? "Your PC doesn't have this folder yet." : null);
  const deleteFolder = useDeleteFolder(pc, { onDeleted: () => onChanged?.() });

  const splitting = useSplitFolder(pc, () => onChanged?.());

  const close = () => setActing((current) => current && { ...current, open: false });
  const choose = afterClosing(close);
  const paused = acting ? pausedOf(acting.folder) : undefined;
  const actingAccount = acting ? listing?.accounts.find((account) => account.folder === acting.folder) : undefined;
  const site = actingAccount?.site;
  const setAccountRow = acting && !actingAccount?.websites ? (
    <SetAccountRow
      busy={pc.busy !== null}
      updating={runs.has(acting.folder)}
      onlyHere={filesOf(acting.folder).length > 0 && filesOf(acting.folder).every((file) => isPhoneOnly(file.id))}
      onPress={choose(() => askSetAccount({ folder: acting.folder, say: pc.say, onSet: onChanged }))}
    />
  ) : null;
  // Without an account there is nothing to update, so the question stands in the place of both.
  const asks = acting !== null && needsAccountOf(acting.folder);

  const sheets = (
    <>
      <Menu open={acting?.open ?? false} onClose={close}>
        {acting ? (
          <>
            <SheetHeading exact>{nameShown(queue, acting.folder)}</SheetHeading>
            <SheetRow
              label="Open"
              icon={AlbumIcon}
              onPress={choose(() => openScreen({ pathname: "/account/[name]", params: { name: acting.folder } }))}
            />
            <KeepRows
              kept={keptAccountOf(prefs.keep, acting.folder) !== null}
              empty={filesOf(acting.folder).length === 0}
              onKeep={choose(() => askKeep({ files: filesOf(acting.folder), album: acting.folder, say: pc.say }))}
              onLetGo={choose(() => keepAccount(acting.folder, null))}
            />
            {asks ? (
              setAccountRow
            ) : (
              <>
                <SheetRow
                  label="Update"
                  icon={ReloadIcon}
                  disabled={pc.busy !== null || runs.has(acting.folder) || updateBlocked !== null}
                  hint={updateBlocked}
                  onPress={choose(() => void updateOne(acting.folder))}
                />
                <SheetRow
                  label="Update settings…"
                  icon={CalendarIcon}
                  disabled={pc.busy !== null || runs.has(acting.folder) || updateBlocked !== null}
                  hint={updateBlocked}
                  onPress={choose(() => openScreen({ pathname: "/update-limits", params: { name: acting.folder } }))}
                />
              </>
            )}
            <SheetRow
              label={paused ? "Resume updates" : "Pause updates"}
              icon={paused ? ResumeIcon : PauseBarsIcon}
              disabled={pc.busy !== null || paused === undefined || whyNotChange("canChangeSettings") !== null}
              hint={whyNotChange("canChangeSettings")}
              onPress={choose(() => void setPaused(acting.folder, !paused))}
            />
            <AddFilesRow busy={pc.busy !== null} updating={runs.has(acting.folder)} onPress={choose(() => askAddFiles(acting.folder, pc.say))} />
            <SplitRow sites={mixedOf(acting.folder)} busy={pc.busy !== null || runs.has(acting.folder)} onPress={choose(() => splitting.ask(acting.folder, mixedOf(acting.folder)))} />
            <SheetRow
              label="Rename…"
              icon={RenameIcon}
              disabled={pc.busy !== null || noRename(acting.folder) !== null}
              hint={noRename(acting.folder)}
              onPress={choose(() => setRenaming(acting.folder))}
            />
            {asks ? null : setAccountRow}
            <SheetRow
              danger
              label="Delete folder"
              icon={BinIcon}
              disabled={pc.busy !== null || runs.has(acting.folder) || whyNotDelete(acting.folder) !== null}
              hint={whyNotDelete(acting.folder)}
              onPress={choose(() => deleteFolder(acting.folder))}
            />
            <SheetRow
              label="Download with options"
              icon={SettingsIcon}
              onPress={choose(() =>
                openScreen({
                  pathname: "/download",
                  params: { account: acting.folder, site: site ?? "x", asked: String(Date.now()) },
                }),
              )}
            />
          </>
        ) : null}
      </Menu>

      {splitting.sheet}
      <RenameFolderSheet
        open={renaming !== null}
        folder={nameShown(queue, renaming ?? "")}
        onClose={() => setRenaming(null)}
        onRename={(to) => renaming && void rename(renaming, to)}
      />
    </>
  );

  return { show: (folder: string) => setActing({ folder, open: true }), sheets, runs, reloadRuns };
}
