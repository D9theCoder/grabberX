"use client";

import { useState } from "react";
import { deleteAccounts, restoreAccounts } from "@/app/library/actions";
import { TrashIcon } from "@/components/gallery/gallery-icons";
import { PauseIcon, PlayIcon, ReloadIcon, TuneIcon } from "@/components/icons";
import { offerUndo } from "@/components/library/folder-undo";
import { GlassButtonGroup, GlassButtonGroupItem, GlassButtonGroupText } from "@/components/liquid-glass/glass-button-group";
import { useClearTint, useGlass } from "@/components/look-provider";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";

const accounts = (count: number) => `${formatCount(count)} ${count === 1 ? "account" : "accounts"}`;

/** What can be done with the selected accounts. It floats over the bottom of the Library, as the files' own bar does. */
export function AccountSelectionBar({
  count,
  allPaused,
  busy,
  canUpdate,
  canDelete,
  onSelectAll,
  onClear,
  onUpdate,
  onLimits,
  onPause,
  onDelete,
  onDone,
}: {
  count: number;
  /** Every one of them is paused, so the button resumes them. */
  allPaused: boolean;
  busy: boolean;
  canUpdate: boolean;
  canDelete: boolean;
  onSelectAll: () => void;
  onClear: () => void;
  onUpdate: () => void;
  onLimits: () => void;
  onPause: () => void;
  onDelete: () => void;
  onDone: () => void;
}) {
  const glass = useGlass();
  const tint = useClearTint();
  const none = count === 0;
  const summary = none ? "Nothing selected" : `${accounts(count)} selected`;
  const pause = allPaused && !none ? "Resume updates" : "Pause updates";
  if (glass) {
    return (
      <div data-selection className="sticky bottom-4 z-20 flex flex-col items-center">
        <GlassButtonGroup aria-label="Selection" className="max-w-full flex-wrap justify-center">
          <GlassButtonGroup material="clear" tint={tint}>
            <GlassButtonGroupText className="font-semibold tabular-nums !opacity-100" aria-live="polite">
              {summary}
            </GlassButtonGroupText>
            <GlassButtonGroupItem onClick={onSelectAll}>Select all</GlassButtonGroupItem>
            <GlassButtonGroupItem disabled={none} onClick={onClear}>
              Clear
            </GlassButtonGroupItem>
          </GlassButtonGroup>
          <GlassButtonGroup material="clear" tint={tint}>
            <GlassButtonGroupItem aria-label="Update" title="Update" disabled={!canUpdate || busy} onClick={onUpdate}>
              <ReloadIcon />
              <span className="max-lg:sr-only">Update</span>
            </GlassButtonGroupItem>
            <GlassButtonGroupItem aria-label="Update settings" title="Update settings" disabled={!canUpdate || busy} onClick={onLimits}>
              <TuneIcon />
              <span className="max-lg:sr-only">Update settings</span>
            </GlassButtonGroupItem>
            <GlassButtonGroupItem aria-label={pause} title={pause} disabled={none || busy} onClick={onPause}>
              {allPaused && !none ? <PlayIcon /> : <PauseIcon />}
              <span className="max-lg:sr-only">{pause}</span>
            </GlassButtonGroupItem>
          </GlassButtonGroup>
          {/* What removes stands apart from what doesn't, on solid ground: red is lost on glass over photos. */}
          <GlassButtonGroup className="bg-surface">
            <GlassButtonGroupItem aria-label="Delete" title="Delete" disabled={!canDelete || busy} onClick={onDelete} className="text-danger">
              <TrashIcon />
              <span className="max-lg:sr-only">Delete</span>
            </GlassButtonGroupItem>
          </GlassButtonGroup>
          <GlassButtonGroup className="bg-primary text-on-primary">
            <GlassButtonGroupItem onClick={onDone}>Done</GlassButtonGroupItem>
          </GlassButtonGroup>
        </GlassButtonGroup>
      </div>
    );
  }
  return (
    <div role="toolbar" aria-label="Selection" className="sticky bottom-4 z-20 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-line-strong bg-surface py-2 pr-2 pl-4">
      <span className="text-label font-semibold tabular-nums" aria-live="polite">
        {summary}
      </span>
      <div className="flex gap-1">
        <Button variant="ghost" size="sm" onClick={onSelectAll}>
          Select all
        </Button>
        <Button variant="ghost" size="sm" disabled={none} onClick={onClear}>
          Clear
        </Button>
      </div>
      <div className="ml-auto flex flex-wrap gap-1">
        <Button size="sm" icon={<ReloadIcon />} disabled={!canUpdate || busy} onClick={onUpdate}>
          Update
        </Button>
        <Button size="sm" icon={<TuneIcon />} disabled={!canUpdate || busy} onClick={onLimits}>
          Update settings
        </Button>
        <Button size="sm" icon={allPaused && !none ? <PlayIcon /> : <PauseIcon />} disabled={none || busy} onClick={onPause}>
          {pause}
        </Button>
        <Button size="sm" variant="danger" icon={<TrashIcon />} disabled={!canDelete || busy} onClick={onDelete}>
          Delete
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}

/** Asks once before several folders go to the Recycle Bin. One that can't go is named, and stays selected. */
export function DeleteAccountsDialog({
  folders,
  size,
  onClose,
  onDeleted,
}: {
  folders: readonly string[] | null;
  size: { files: number; bytes: number } | null;
  onClose: () => void;
  onDeleted: (deleted: readonly string[]) => void;
}) {
  const [asked, setAsked] = useState({ count: folders?.length ?? 0, size });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (folders !== null && !busy && (folders.length !== asked.count || size?.files !== asked.size?.files)) setAsked({ count: folders.length, size });

  function close() {
    setError(null);
    onClose();
  }

  async function confirm() {
    if (folders === null) return;
    setBusy(true);
    setError(null);
    try {
      const { deleted, problems } = await deleteAccounts([...folders]);
      if (deleted.length > 0) {
        offerUndo(`Deleted ${deleted.length === 1 ? deleted[0] : accounts(deleted.length)}`, async () => {
          const back = await restoreAccounts(deleted);
          const missed = deleted.length - back.length;
          return missed === 0 ? `Brought back ${accounts(back.length)}` : `${accounts(missed)} couldn't be brought back. Restore ${missed === 1 ? "it" : "them"} from the Recycle Bin.`;
        });
        onDeleted(deleted);
      }
      if (problems.length > 0) setError(problems.length === 1 ? problems[0]! : `${accounts(problems.length)} couldn't be deleted. ${problems[0]}`);
      else close();
    } catch {
      setError("The folders couldn't be deleted.");
    } finally {
      setBusy(false);
    }
  }

  const what = asked.size ? `All ${formatCount(asked.size.files)} ${asked.size.files === 1 ? "file" : "files"} (${formatBytes(asked.size.bytes)})` : "Everything in the folders";
  return (
    <Alert open={folders !== null} title={`Delete ${accounts(asked.count)}?`} confirmLabel="Delete" busy={busy} onCancel={close} onConfirm={() => void confirm()}>
      {what} and the download history in them move to the Recycle Bin.
      {error ? (
        <span role="alert" className="mt-2 block text-danger">
          {error}
        </span>
      ) : null}
    </Alert>
  );
}
