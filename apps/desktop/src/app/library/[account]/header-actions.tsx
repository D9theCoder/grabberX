"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { updateAccount } from "@/app/library/actions";
import { TrashIcon } from "@/components/gallery/gallery-icons";
import { useContextMenu } from "@/components/context-menu";
import type { MenuEntry } from "@/components/context-menu";
import { FolderIcon, MoreIcon, PlusIcon, TuneIcon } from "@/components/icons";
import { useGlass } from "@/components/look-provider";
import { DeleteFolderDialog } from "@/components/library/delete-folder";
import { AddFilesDialog } from "@/components/library/own-files-dialogs";
import { UpdateLimitDialog } from "@/components/library/update-limit-dialog";
import { openAccountFolder } from "@/components/open-folder";
import { Button, SwapLabel } from "@/components/ui/button";
import { GlassBar } from "@/components/ui/glass";
import { cn } from "@/lib/cn";
import type { RunStatus } from "@grabberx/shared/lib/spec";
import { notifyRunsChanged } from "@/lib/task-list";
import { updateAccountMessage } from "@/lib/update-messages";
import type { UpdateMessage } from "@/lib/update-messages";

/** Update, its settings, and a menu for the rest. Update reads Queued or Running while the account has a run. */
export function HeaderActions({
  account,
  runStatus,
  hasLocalFolder = true,
  removed = false,
  updates = true,
  size,
}: {
  account: string;
  runStatus?: RunStatus;
  hasLocalFolder?: boolean;
  /** The folder just went to the Recycle Bin: there is nothing here to act on. */
  removed?: boolean;
  /** Off in Singles and in a folder of the user's own files, which have no account to update. */
  updates?: boolean;
  size: { files: number; bytes: number };
}) {
  const router = useRouter();
  const menu = useContextMenu();
  // In glass a button with an icon is the icon alone, and these need their words.
  const glass = useGlass();
  const [deleting, setDeleting] = useState(false);
  const [limiting, setLimiting] = useState(false);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<UpdateMessage | null>(null);

  async function update() {
    setBusy(true);
    setMessage(null);
    try {
      const result = await updateAccount(account);
      if (result.ok) notifyRunsChanged();
      setMessage(result.ok ? updateAccountMessage(account, result.data) : { tone: "danger", text: result.error });
    } catch {
      setMessage({ tone: "danger", text: "The update couldn't be started." });
    } finally {
      setBusy(false);
    }
  }

  function openFolder() {
    void openAccountFolder(account).then((problem) => {
      if (problem) setMessage({ tone: "danger", text: problem });
    });
  }

  const more: MenuEntry[] = [
    ...(hasLocalFolder ? [{ label: "Open folder", glassIcon: <FolderIcon />, onSelect: openFolder }] : []),
    ...(hasLocalFolder && updates ? [{ label: "Add files…", glassIcon: <PlusIcon />, disabled: runStatus !== undefined, onSelect: () => setAdding(true) }] : []),
    ...(hasLocalFolder && !removed ? (["separator"] as const) : []),
    ...(removed
      ? []
      : [{ label: hasLocalFolder ? "Delete folder…" : "Delete from Google Drive…", glassIcon: <TrashIcon />, danger: true, disabled: runStatus !== undefined, onSelect: () => setDeleting(true) }]),
  ];

  return (
    // The status has its own room: beside the buttons, or under them when the window is narrow. It covers nothing.
    <div className="flex min-w-0 flex-1 flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-3">
      <div className="flex min-w-0 flex-wrap justify-end gap-2">
        <GlassBar>
          {updates ? (
            <>
              <Button variant="primary" loading={busy} disabled={runStatus !== undefined || removed} onClick={() => void update()}>
                <SwapLabel others={["Update", "Queued", "Running"]}>
                  {runStatus === undefined ? "Update" : runStatus === "queued" ? "Queued" : "Running"}
                </SwapLabel>
              </Button>
              <Button icon={glass ? undefined : <TuneIcon />} disabled={runStatus !== undefined || removed} onClick={() => setLimiting(true)}>
                Update settings
              </Button>
            </>
          ) : hasLocalFolder ? (
            <Button icon={glass ? undefined : <PlusIcon />} disabled={runStatus !== undefined} onClick={() => setAdding(true)}>
              Add files
            </Button>
          ) : null}
          {more.length > 0 ? (
            <Button
              aria-label="More actions"
              aria-haspopup="menu"
              aria-expanded={false}
              title="More actions"
              className="glass:w-10 glass:!px-0"
              onClick={(event) => menu.open(event, `Actions for ${account}`, more)}
            >
              <MoreIcon strokeWidth={2.5} className="size-4" />
            </Button>
          ) : null}
        </GlassBar>
      </div>
      <p
        role="status"
        className={cn(
          "m-0 min-h-8 w-full text-right text-small leading-[15px] sm:order-first sm:min-h-0 sm:w-auto sm:min-w-0 sm:flex-1",
          message?.tone === "danger" ? "text-danger" : "text-ink-2",
        )}
      >
        {message?.text}
      </p>
      <AddFilesDialog folder={adding ? account : null} onClose={() => setAdding(false)} onMessage={setMessage} />
      <UpdateLimitDialog folders={limiting ? [account] : null} onClose={() => setLimiting(false)} onMessage={setMessage} />
      <DeleteFolderDialog folder={deleting ? account : null} size={size} driveOnly={!hasLocalFolder} onClose={() => setDeleting(false)} onDeleted={() => router.push("/library")} />
    </div>
  );
}
