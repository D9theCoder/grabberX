"use client";

import { useRouter } from "next/navigation";
import { createContext, use, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { discardFolder, makeFolder } from "@/app/library/own-actions";
import { AccountField } from "@/components/download/account-field";
import { MediaPicker } from "@/components/library/media-picker";
import { Button } from "@/components/ui/button";
import { DialogActions, LookDialog } from "@/components/ui/look-dialog";
import { Switch } from "@/components/ui/switch";
import { TextField } from "@/components/ui/text-field";
import { copyFiles } from "@/lib/copy-files";
import { formatCount } from "@grabberx/shared/lib/format";
import { ownFolderProblem, typedAccount } from "@grabberx/shared/lib/own-files";
import type { TypedAccount } from "@grabberx/shared/lib/own-files";
import { addedMessage } from "@grabberx/shared/lib/own-upload";
import type { AddProgress, AddResult } from "@grabberx/shared/lib/own-upload";
import { validateAccount } from "@grabberx/shared/lib/sites";

interface Said {
  tone: "info" | "danger";
  text: string;
}

function Problem({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="m-0 text-label break-words text-danger">
      {children}
    </p>
  );
}

/** While files are copied: how far it is, and Stop in the place of Save. What was copied stays. */
function Copying({ progress, onStop }: { progress: AddProgress; onStop: () => void }) {
  const percent = Math.floor(progress.fraction * 100);
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <div role="progressbar" aria-label="Files copied" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="h-1 w-full overflow-hidden rounded-full bg-line">
          <div className="h-full w-full rounded-full bg-primary transition-transform duration-400 ease-linear" style={{ transform: `translateX(${percent - 100}%)` }} />
        </div>
        <p className="m-0 text-small text-ink-2 tabular-nums">
          Copying {formatCount(Math.min(progress.done + 1, progress.total))} of {formatCount(progress.total)}
        </p>
      </div>
      <div className="flex justify-end">
        <Button onClick={onStop}>Stop</Button>
      </div>
    </>
  );
}

/** Copies files, one lot at a time, and stops when the form goes away. */
function useCopying(onBusy: (busy: boolean) => void) {
  const [progress, setProgress] = useState<AddProgress | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  return {
    progress,
    stop: () => abort.current?.abort(),
    async copy(folder: string, files: readonly File[]): Promise<AddResult> {
      const controller = (abort.current = new AbortController());
      onBusy(true);
      setProgress({ done: 0, total: files.length, fraction: 0 });
      try {
        return await copyFiles(folder, files, controller.signal, setProgress);
      } finally {
        setProgress(null);
        onBusy(false);
      }
    },
  };
}

function NewFolderForm({ onBusy, onClose, onDone }: { onBusy: (busy: boolean) => void; onClose: () => void; onDone: (folder: string, said: Said) => void }) {
  const [name, setName] = useState("");
  const [linked, setLinked] = useState(false);
  const [account, setAccount] = useState<TypedAccount>({ site: "x", account: "" });
  const [files, setFiles] = useState<File[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The PC won't link this account; said under its field until it changes. */
  const [refused, setRefused] = useState<string | null>(null);
  const copying = useCopying(onBusy);

  const folder = name.trim();
  const nameError = ownFolderProblem(folder) ?? undefined;
  const checked = linked && account.account.trim() ? validateAccount(account.site, account.account) : null;
  const ready = folder !== "" && !nameError && files.length > 0 && (!linked || checked?.ok === true);

  async function save() {
    setSaving(true);
    setError(null);
    setRefused(null);
    try {
      const made = await makeFolder({ folder, ...(linked ? { linked: account } : {}) });
      if (!made.ok) return "field" in made ? setRefused(made.error) : setError(made.error);
      const result = await copying.copy(made.data.folder, files);
      if (result.added === 0) {
        await discardFolder(made.data.folder);
        if (!result.stopped) setError(result.error ?? "None of the files could be added, so the folder wasn't made.");
        return;
      }
      onDone(made.data.folder, addedMessage(made.data.folder, result));
    } catch {
      setError("The folder couldn't be made. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && !saving) void save();
      }}
      className="flex flex-col gap-4"
    >
      <TextField label="Folder name" value={name} error={nameError} disabled={saving} autoFocus onChange={(event) => setName(event.target.value)} />
      <div className="flex flex-col gap-2">
        <Switch
          label="Linked to an account"
          info="A linked folder is updated like any other account. Its first update reads the whole account, so a post you already have can be saved twice. Duplicates in the Library finds those. A folder without a link is never updated."
          checked={linked}
          disabled={saving}
          onChange={setLinked}
          className="py-0"
        />
        {linked ? (
          <fieldset disabled={saving} className="m-0 min-w-0 border-0 p-0">
            <AccountField
              site={account.site}
              value={account.account}
              accounts={[]}
              error={checked && !checked.ok ? checked.message : (refused ?? undefined)}
              onSite={(site) => {
                setRefused(null);
                setAccount((current) => ({ ...current, site }));
              }}
              onInput={(raw) => {
                setRefused(null);
                setAccount((current) => typedAccount(current.site, current.account, raw));
              }}
              onPick={() => undefined}
            />
          </fieldset>
        ) : null}
      </div>
      <MediaPicker files={files} disabled={saving} onChange={setFiles} />
      {error ? <Problem>{error}</Problem> : null}
      {copying.progress ? <Copying progress={copying.progress} onStop={copying.stop} /> : <DialogActions confirm="Save" busy={saving} disabled={!ready} onCancel={onClose} />}
    </form>
  );
}

/** Makes a folder for photos and videos of the user's own, with or without an account it gets updates from. */
function NewFolderDialog({ open, onClose, onMessage }: { open: boolean; onClose: () => void; onMessage: (message: Said) => void }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    // A click beside it must not end a copy that is under way. Stop does.
    <LookDialog open={open} title="New folder" wide onClose={() => !busy && onClose()}>
      {open ? (
        <NewFolderForm
          onBusy={setBusy}
          onClose={onClose}
          onDone={(folder, said) => {
            onClose();
            onMessage(said);
            if (said.tone === "info") router.push(`/library/${encodeURIComponent(folder)}`);
            else router.refresh();
          }}
        />
      ) : null}
    </LookDialog>
  );
}

function AddFilesForm({ folder, onBusy, onClose, onDone }: { folder: string; onBusy: (busy: boolean) => void; onClose: () => void; onDone: (said: Said) => void }) {
  const [files, setFiles] = useState<File[]>([]);
  const copying = useCopying(onBusy);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (files.length > 0 && !copying.progress) void copying.copy(folder, files).then((result) => onDone(addedMessage(folder, result)));
      }}
      className="flex flex-col gap-4"
    >
      <MediaPicker files={files} disabled={copying.progress !== null} onChange={setFiles} />
      {copying.progress ? <Copying progress={copying.progress} onStop={copying.stop} /> : <DialogActions confirm="Save" busy={false} disabled={files.length === 0} onCancel={onClose} />}
    </form>
  );
}

/** Adds photos and videos of the user's own to a folder that is in the library. */
export function AddFilesDialog({ folder, onClose, onMessage }: { folder: string | null; onClose: () => void; onMessage: (message: Said) => void }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <LookDialog open={folder !== null} title={`Add files to ${folder ?? ""}`} wide onClose={() => !busy && onClose()}>
      {folder !== null ? (
        <AddFilesForm
          key={folder}
          folder={folder}
          onBusy={setBusy}
          onClose={onClose}
          onDone={(said) => {
            onClose();
            onMessage(said);
            router.refresh();
          }}
        />
      ) : null}
    </LookDialog>
  );
}

const NewFolder = createContext<{ open: () => void; said: Said | null; dismiss: () => void } | null>(null);

/**
 * Holds New folder around all of the Library. The first folder turns the empty page into the full one while its files
 * are still being copied, and a dialog that belonged to either page would go with it, and the copy too.
 */
export function NewFolderHost({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [said, setSaid] = useState<Said | null>(null);
  const show = () => {
    setSaid(null);
    setOpen(true);
  };
  return (
    <NewFolder value={{ open: show, said, dismiss: () => setSaid(null) }}>
      {children}
      <NewFolderDialog open={open} onClose={() => setOpen(false)} onMessage={setSaid} />
    </NewFolder>
  );
}

export function useNewFolder() {
  const host = use(NewFolder);
  if (!host) throw new Error("New folder needs its host around the page.");
  return host;
}

/** For a library that is still empty, where the Library's own tools aren't shown. */
export function NewFolderLink({ children }: { children: string }) {
  const { open, said } = useNewFolder();
  return (
    <>
      <button type="button" onClick={open} className="text-link hover:underline">
        {children}
      </button>
      {said?.tone === "danger" ? <Problem>{said.text}</Problem> : null}
    </>
  );
}
