"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useTransition } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { pausedAccountList, setAccountPausedAction, setAccountsPausedAction } from "@/app/actions";
import { updateAccount, updateSelected } from "@/app/library/actions";
import { useContextMenu } from "@/components/context-menu";
import type { MenuEntry } from "@/components/context-menu";
import { TrashIcon } from "@/components/gallery/gallery-icons";
import { AlertIcon, ClockIcon, FolderIcon, LinkIcon, OpenIcon, PauseIcon, PencilIcon, PlayIcon, PlusIcon, ReloadIcon, SelectIcon, SlidersIcon } from "@/components/icons";
import type { LibraryMessage } from "@/components/library-table";
import { openAccountFolder } from "@/components/open-folder";
import { notifyPausedChanged, PAUSED_CHANGED_EVENT } from "@/lib/paused-events";
import { notifyRunsChanged } from "@/lib/task-list";
import { updateAccountMessage, updateAllMessage } from "@/lib/update-messages";

export type AccountActions = ReturnType<typeof useAccountActions>;

/** What can be done with one account, shared by the Library's grid and list. */
export function useAccountActions({
  busy,
  version,
  driveOnly,
  isMixed = () => false,
  needsAccount = () => false,
  hasNoAccount = () => false,
  ownFiles = () => false,
  onSelect,
  onBusy: setBusy,
  onMessage: setMessage,
}: {
  busy: string | null;
  /** Changes when the page's data is reloaded: a run may have paused an account meanwhile. */
  version: unknown;
  /** The account is only on Google Drive, so there is no folder here to delete. */
  driveOnly: (folder: string) => boolean;
  /** The account holds downloads from more than one site and can be split. */
  isMixed?: (folder: string) => boolean;
  /** Nothing says which account it is, so the menu asks for that in the place of Update. */
  needsAccount?: (folder: string) => boolean;
  /** Its files are from many websites, so no account can be set. */
  hasNoAccount?: (folder: string) => boolean;
  /** The folder holds only the user's own files, so nothing about updates is offered. */
  ownFiles?: (folder: string) => boolean;
  /** Starts a selection with this account. */
  onSelect?: (folder: string) => void;
  onBusy: (busy: string | null) => void;
  onMessage: (message: LibraryMessage | null) => void;
}) {
  const router = useRouter();
  const menu = useContextMenu();
  const [paused, setPaused] = useState<string[] | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [limiting, setLimiting] = useState<string[] | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [splitting, setSplitting] = useState<string | null>(null);
  const [settingAccount, setSettingAccount] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      pausedAccountList()
        .then((list) => {
          if (!cancelled) setPaused(list);
        })
        .catch(() => {
          if (!cancelled) setPaused([]);
        });
    void load();
    // The Updates menu can resume an account while this page is open.
    window.addEventListener(PAUSED_CHANGED_EVENT, load);
    return () => {
      cancelled = true;
      window.removeEventListener(PAUSED_CHANGED_EVENT, load);
    };
  }, [version]);

  const isPaused = useCallback(
    (folder: string) => (paused ?? []).some((name) => name.toLowerCase() === folder.toLowerCase()),
    [paused],
  );

  function togglePause(folder: string) {
    const next = !isPaused(folder);
    startTransition(async () => {
      try {
        const result = await setAccountPausedAction({ folder, paused: next });
        if (result.ok) {
          setPaused(result.data);
          notifyPausedChanged();
        } else setMessage({ tone: "danger", text: result.error });
      } catch {
        setMessage({ tone: "danger", text: "That account's pause couldn't be changed." });
      }
    });
  }

  function pauseMany(folders: string[], next: boolean) {
    setBusy("selected");
    startTransition(async () => {
      try {
        const result = await setAccountsPausedAction({ folders, paused: next });
        if (result.ok) {
          setPaused(result.data);
          notifyPausedChanged();
        } else setMessage({ tone: "danger", text: result.error });
      } catch {
        setMessage({ tone: "danger", text: "The pause for those accounts couldn't be changed." });
      } finally {
        setBusy(null);
      }
    });
  }

  function update(folder: string) {
    setBusy(folder);
    setMessage(null);
    startTransition(async () => {
      try {
        const result = await updateAccount(folder);
        if (result.ok) notifyRunsChanged();
        setMessage(result.ok ? updateAccountMessage(folder, result.data) : { tone: "danger", text: result.error });
      } catch {
        setMessage({ tone: "danger", text: "The update couldn't be started." });
      } finally {
        setBusy(null);
      }
    });
  }

  function updateMany(folders: string[], key: string, done?: () => void) {
    setBusy(key);
    setMessage(null);
    startTransition(async () => {
      try {
        const result = await updateSelected(folders);
        if (result.ok && result.data.started > 0) notifyRunsChanged();
        if (result.ok) done?.();
        setMessage(result.ok ? updateAllMessage(result.data) : { tone: "danger", text: result.error });
      } catch {
        setMessage({ tone: "danger", text: "The updates couldn't be started." });
      } finally {
        setBusy(null);
      }
    });
  }

  function openFolder(folder: string) {
    void openAccountFolder(folder).then((problem) => {
      if (problem) setMessage({ tone: "danger", text: problem });
    });
  }

  function menuFor(folder: string): MenuEntry[] {
    const onPc = !driveOnly(folder);
    const mixed = onPc && isMixed(folder);
    const asks = onPc && needsAccount(folder);
    const updates = !ownFiles(folder) && !asks;
    const setAccount: MenuEntry = { label: "Set account…", glassIcon: <LinkIcon />, disabled: busy !== null, onSelect: () => setSettingAccount(folder) };
    return [
      ...(mixed
        ? ([{ label: "Split mixed sites…", glassIcon: <AlertIcon />, disabled: busy !== null, onSelect: () => setSplitting(folder) }, "separator"] satisfies MenuEntry[])
        : []),
      { label: "Open", glassIcon: <OpenIcon />, onSelect: () => router.push(`/library/${encodeURIComponent(folder)}`) },
      ...(asks ? [setAccount] : []),
      ...(updates
        ? ([
            { label: "Update", glassIcon: <ReloadIcon />, disabled: busy !== null, onSelect: () => update(folder) },
            { label: "Update settings…", glassIcon: <ClockIcon />, disabled: busy !== null, onSelect: () => setLimiting([folder]) },
          ] satisfies MenuEntry[])
        : []),
      ...(onPc ? [{ label: "Add files…", glassIcon: <PlusIcon />, onSelect: () => setAdding(folder) }] : []),
      { label: "Open folder", glassIcon: <FolderIcon />, onSelect: () => openFolder(folder) },
      ...(updates
        ? [
            {
              label: isPaused(folder) ? "Resume updates" : "Pause updates",
              glassIcon: isPaused(folder) ? <PlayIcon /> : <PauseIcon />,
              disabled: busy !== null || paused === null,
              onSelect: () => togglePause(folder),
            },
          ]
        : []),
      ...(onSelect ? [{ label: "Select", glassIcon: <SelectIcon />, onSelect: () => onSelect(folder) }] : []),
      "separator",
      { label: "Rename…", glassIcon: <PencilIcon />, disabled: busy !== null, onSelect: () => setRenaming(folder) },
      ...(onPc && !asks && !hasNoAccount(folder) ? [setAccount] : []),
      ...(updates ? [{ label: "Download with options", glassIcon: <SlidersIcon />, onSelect: () => router.push(`/?account=${encodeURIComponent(folder)}`) }] : []),
      ...(["separator", { label: onPc ? "Delete folder…" : "Delete from Google Drive…", glassIcon: <TrashIcon />, danger: true, disabled: busy !== null, onSelect: () => setDeleting(folder) }] satisfies MenuEntry[]),
    ];
  }

  /** For a right click on an account, or the button that stands for one. */
  function openMenu(event: ReactMouseEvent, folder: string) {
    event.preventDefault();
    menu.open(event, `Actions for ${folder}`, menuFor(folder));
  }

  return {
    busy,
    isPaused,
    update,
    updateMany,
    pauseMany,
    settingAccount,
    setAccount: setSettingAccount,
    adding,
    addFiles: setAdding,
    renaming,
    rename: setRenaming,
    limiting,
    limit: setLimiting,
    deleting,
    askDelete: setDeleting,
    splitting,
    split: setSplitting,
    openMenu,
  };
}
