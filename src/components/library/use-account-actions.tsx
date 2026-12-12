"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useTransition } from "react";
import { pausedAccountList, setAccountPausedAction } from "@/app/actions";
import { updateAccount, updateSelected } from "@/app/library/actions";
import type { MenuEntry } from "@/components/context-menu";
import { FolderIcon, OpenIcon, PauseIcon, PencilIcon, PlayIcon, ReloadIcon, SlidersIcon } from "@/components/icons";
import type { LibraryMessage } from "@/components/library-table";
import { notifyRunsChanged } from "@/lib/task-list";
import { updateAccountMessage, updateAllMessage } from "@/lib/update-messages";

export interface AccountActions {
  busy: string | null;
  /** Null until the list has been read; the pause switches mean nothing before that. */
  paused: readonly string[] | null;
  isPaused: (folder: string) => boolean;
  update: (folder: string) => void;
  updateMany: (folders: string[], key: string, done?: () => void) => void;
  openFolder: (folder: string) => void;
  togglePause: (folder: string) => void;
  /** The account being renamed. */
  renaming: string | null;
  rename: (folder: string | null) => void;
  menuFor: (folder: string) => MenuEntry[];
}

/** What can be done with one account, shared by the Library's grid and list. */
export function useAccountActions({
  busy,
  version,
  onBusy: setBusy,
  onMessage: setMessage,
}: {
  busy: string | null;
  /** Changes when the page's data is reloaded: a run may have paused an account meanwhile. */
  version: unknown;
  onBusy: (busy: string | null) => void;
  onMessage: (message: LibraryMessage | null) => void;
}): AccountActions {
  const router = useRouter();
  const [paused, setPaused] = useState<string[] | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  useEffect(() => {
    let cancelled = false;
    pausedAccountList()
      .then((list) => {
        if (!cancelled) setPaused(list);
      })
      .catch(() => {
        if (!cancelled) setPaused([]);
      });
    return () => {
      cancelled = true;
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
        if (result.ok) setPaused(result.data);
        else setMessage({ tone: "danger", text: result.error });
      } catch {
        setMessage({ tone: "danger", text: "That account's pause couldn't be changed." });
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
    // A failed open is not worth a message here, but it must not become an unhandled rejection.
    void fetch("/api/open-folder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folder }),
    }).catch(() => undefined);
  }

  function menuFor(folder: string): MenuEntry[] {
    return [
      { label: "Open", glassIcon: <OpenIcon />, onSelect: () => router.push(`/library/${encodeURIComponent(folder)}`) },
      { label: "Update", glassIcon: <ReloadIcon />, disabled: busy !== null, onSelect: () => update(folder) },
      { label: "Open folder", glassIcon: <FolderIcon />, onSelect: () => openFolder(folder) },
      {
        label: isPaused(folder) ? "Resume updates" : "Pause updates",
        glassIcon: isPaused(folder) ? <PlayIcon /> : <PauseIcon />,
        disabled: busy !== null || paused === null,
        onSelect: () => togglePause(folder),
      },
      "separator",
      { label: "Rename…", glassIcon: <PencilIcon />, disabled: busy !== null, onSelect: () => setRenaming(folder) },
      { label: "Download with options", glassIcon: <SlidersIcon />, onSelect: () => router.push(`/?account=${encodeURIComponent(folder)}`) },
    ];
  }

  return {
    busy,
    paused,
    isPaused,
    update,
    updateMany,
    openFolder,
    togglePause,
    renaming,
    rename: setRenaming,
    menuFor,
  };
}
