"use client";

import { SiteTag } from "@/components/site-tag";
import { albumName } from "@grabberx/shared/lib/album-name";
import { useEffect, useState, useTransition } from "react";
import { driveAccountsAction } from "@/app/settings/drive-actions";
import { CoverPicture } from "@/components/library-cover";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { LookDialog } from "@/components/ui/look-dialog";
import type { DrivePickerAccount } from "@/lib/drive-picker";
import type { ActionResult } from "@grabberx/shared/lib/spec";
import { formatCount } from "@grabberx/shared/lib/format";
import { cn } from "@/lib/cn";

interface PickerProps {
  accounts: readonly string[];
  selected: readonly string[];
  note: (account: string) => string;
  onSave: (accounts: string[]) => Promise<ActionResult<unknown>>;
  onClose: () => void;
}

function Picker({ accounts, selected, note, onSave, onClose, albums }: PickerProps & { albums: Record<string, DrivePickerAccount> }) {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(selected.map((name) => name.toLowerCase())));
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();
  const count = accounts.filter((name) => chosen.has(name.toLowerCase())).length;

  function toggle(account: string, on: boolean) {
    setChosen((current) => {
      const next = new Set(current);
      if (on) next.add(account.toLowerCase());
      else next.delete(account.toLowerCase());
      return next;
    });
  }

  function save() {
    const listed = new Set(accounts.map((name) => name.toLowerCase()));
    // An account chosen before whose folder isn't here now can't be seen in the list, so it isn't unticked either.
    const unseen = selected.filter((name) => !listed.has(name.toLowerCase()));
    setError(null);
    startSaving(async () => {
      const result = await onSave([...unseen, ...accounts.filter((name) => chosen.has(name.toLowerCase()))]);
      if (result.ok) onClose();
      else setError(result.error);
    });
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <span aria-live="polite" className="text-small text-ink-2 tabular-nums">
          {count} of {formatCount(accounts.length)} chosen
        </span>
        <span className="flex gap-2">
          <Button disabled={saving} onClick={() => setChosen(new Set(accounts.map((name) => name.toLowerCase())))}>
            Select all
          </Button>
          <Button disabled={saving} onClick={() => setChosen(new Set())}>
            Clear
          </Button>
        </span>
      </div>

      <ul
        data-check-list
        aria-label="Accounts"
        // Without `relative` the checkboxes' hidden inputs would escape this list and make the dialog around it scroll too.
        className="relative m-0 -mx-3 grid min-h-0 max-h-[30rem] list-none auto-rows-max grid-cols-3 gap-3 overflow-x-hidden overflow-y-auto overscroll-contain px-3 pt-1 pb-2"
      >
        {accounts.map((account) => {
          const on = chosen.has(account.toLowerCase());
          const { cover, ...known } = albums[account] ?? {};
          const album = { folder: account, ...known };
          const text = note(account);
          return (
            <li key={account} className="min-w-0">
              <label className="flex min-w-0 cursor-pointer flex-col gap-1.5" title={`${account}\n${text}`}>
                <span
                  aria-hidden="true"
                  className={cn("relative aspect-square overflow-hidden rounded-lg bg-sunken outline-2 outline-offset-2", on ? "outline-link" : "outline-transparent")}
                >
                  {cover ? <CoverPicture account={account} item={cover} size={240} /> : null}
                </span>
                <span className="flex min-w-0 items-center justify-between gap-2">
                  <span className="min-w-0">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="min-w-0 truncate">{albumName(album)}</span>
                      <SiteTag album={album} />
                    </span>
                    <span className="block truncate text-small text-ink-2 tabular-nums">{text}</span>
                  </span>
                  <Checkbox checked={on} disabled={saving} onChange={(next) => toggle(account, next)} />
                </span>
              </label>
            </li>
          );
        })}
      </ul>

      {error ? (
        <p role="alert" className="m-0 text-small text-danger">
          {error}
        </p>
      ) : null}

      <div className="flex justify-end gap-2">
        <Button disabled={saving} onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" loading={saving} onClick={save}>
          Save
        </Button>
      </div>
    </div>
  );
}

/** Which accounts Drive syncs. Ticking only marks them: nothing is saved, so nothing uploads, until Save. */
export function DriveAccountPicker({ open, ...props }: PickerProps & { open: boolean }) {
  const [albums, setAlbums] = useState<Record<string, DrivePickerAccount>>({});
  // A new draft each time it opens. Closing keeps the old one, so nothing changes while the dialog fades away.
  const [wasOpen, setWasOpen] = useState(open);
  const [opened, setOpened] = useState(0);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setOpened(opened + 1);
  }

  // Only once it is opened: a cover means reading that account's folder.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void driveAccountsAction()
      .then((next) => {
        if (!cancelled) setAlbums(next);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open]);

  return (
    <LookDialog wide listScrolls open={open} title="Accounts to sync" onClose={props.onClose}>
      <Picker key={opened} {...props} albums={albums} />
    </LookDialog>
  );
}
