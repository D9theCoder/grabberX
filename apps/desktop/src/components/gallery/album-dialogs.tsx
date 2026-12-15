"use client";

import { Dialog } from "@base-ui/react/dialog";
import { useEffect, useState, useTransition } from "react";
import type { ReactNode } from "react";
import { albumListAction, changeAlbumAction, createAlbumAction, renameAlbumAction } from "@/app/library/gallery-actions";
import { StackIcon } from "@/components/icons";
import { GlassDialog, GlassDialogContent, GlassDialogTitle } from "@/components/liquid-glass/glass-dialog";
import { useGlass, useShadcn } from "@/components/look-provider";
import { Button } from "@/components/ui/button";
import { GlassPane } from "@/components/ui/glass";
import { ShadcnDialog } from "@/components/ui/shadcn";
import { TextField } from "@/components/ui/text-field";
import { cn } from "@/lib/cn";
import { ALBUM_NAME_MAX } from "@grabberx/shared/lib/albums";
import type { AlbumPost, AlbumSummary } from "@grabberx/shared/lib/albums";
import { formatCount } from "@grabberx/shared/lib/format";

/** The app's dialog: the look's own, or in Classic Base UI's over a dimmed page. */
function DialogShell({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const glass = useGlass();
  const shadcn = useShadcn();
  const change = (next: boolean) => {
    if (!next) onClose();
  };
  if (shadcn) {
    return (
      <ShadcnDialog open={open} title={title} onClose={onClose}>
        {children}
      </ShadcnDialog>
    );
  }
  if (glass) {
    return (
      <GlassDialog open={open} onOpenChange={change}>
        <GlassDialogContent>
          <GlassDialogTitle className="break-words">{title}</GlassDialogTitle>
          <GlassPane>{children}</GlassPane>
        </GlassDialogContent>
      </GlassDialog>
    );
  }
  return (
    <Dialog.Root open={open} onOpenChange={change}>
      <Dialog.Portal>
        <Dialog.Backdrop data-scrim className="fixed inset-0 z-[55] bg-black/25 transition-opacity duration-180 data-starting-style:opacity-0 data-ending-style:opacity-0" />
        <Dialog.Popup className="fixed top-1/2 left-1/2 z-[56] max-h-[calc(100dvh-32px)] w-[min(380px,calc(100vw-32px))] -translate-1/2 overflow-y-auto rounded-[14px] bg-surface p-5 text-ink shadow-float outline-none transition-[scale,opacity] duration-240 ease-out data-starting-style:scale-[0.96] data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-140">
          <Dialog.Title className="m-0 mb-3 text-title break-words">{title}</Dialog.Title>
          {children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Kept while a dialog fades out, so it never empties on the way. */
function useKept<T>(value: T | null): T | null {
  const [kept, setKept] = useState(value);
  if (value !== null && value !== kept) setKept(value);
  return kept;
}

function AddForm({ posts, onDone }: { posts: AlbumPost[]; onDone: (message: string | null) => void }) {
  const [albums, setAlbums] = useState<AlbumSummary[] | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();
  const what = posts.length === 1 ? "1 post" : `${formatCount(posts.length)} posts`;

  useEffect(() => {
    let current = true;
    void albumListAction().then((list) => {
      if (current) setAlbums(list);
    });
    return () => {
      current = false;
    };
  }, []);

  function addTo(album: AlbumSummary) {
    setError(null);
    startSaving(async () => {
      const result = await changeAlbumAction(album.id, posts, true).catch(() => null);
      if (!result) return setError("The album couldn't be changed.");
      if (!result.ok) return setError(result.error);
      onDone(result.data === 0 ? `Already in ${album.name}` : `Added ${result.data === 1 ? "1 post" : `${formatCount(result.data)} posts`} to ${album.name}`);
    });
  }

  function create() {
    setError(null);
    startSaving(async () => {
      const result = await createAlbumAction(name, posts).catch(() => null);
      if (!result) return setError("The album couldn't be made.");
      if (!result.ok) return setError(result.error);
      onDone(`Added ${what} to ${result.data.name}`);
    });
  }

  return (
    <div className="flex flex-col gap-4">
      {albums === null ? (
        // The list's place, so the form below doesn't jump when it arrives.
        <p className="m-0 min-h-10 text-small text-ink-2">Loading albums…</p>
      ) : albums.length > 0 ? (
        <ul className="m-0 flex max-h-64 list-none flex-col gap-0.5 overflow-y-auto p-0">
          {albums.map((album) => (
            <li key={album.id}>
              <button
                type="button"
                disabled={saving}
                onClick={() => addTo(album)}
                className={cn("flex w-full items-center gap-3 rounded-sm px-2 py-2 text-left transition-colors duration-140 hover:bg-fill disabled:opacity-50")}
              >
                <StackIcon className="size-4 flex-none text-ink-2" />
                <span className="min-w-0 flex-1 truncate">{album.name}</span>
                <span className="flex-none text-small text-ink-2 tabular-nums">{formatCount(album.posts)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          create();
        }}
        className="flex flex-col gap-3"
      >
        <TextField
          label="New album"
          value={name}
          maxLength={ALBUM_NAME_MAX}
          error={error ?? undefined}
          hint={error ? undefined : `Starts with these ${what}. Files stay where they are.`}
          disabled={saving}
          autoFocus={albums !== null && albums.length === 0}
          onChange={(event) => setName(event.target.value)}
        />
        <div className="flex justify-end gap-2">
          <Button disabled={saving} onClick={() => onDone(null)}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={saving} disabled={name.trim() === ""}>
            Make album
          </Button>
        </div>
      </form>
    </div>
  );
}

/** Puts posts in one of the user's albums, or in a new one. `onDone` gets what to say, or null when cancelled. */
export function AddToAlbumDialog({ posts, onDone }: { posts: AlbumPost[] | null; onDone: (message: string | null) => void }) {
  const shown = useKept(posts);
  return (
    <DialogShell open={posts !== null} title="Add to album" onClose={() => onDone(null)}>
      {shown ? <AddForm key={shown.length + (shown[0]?.key ?? "")} posts={shown} onDone={onDone} /> : null}
    </DialogShell>
  );
}

function RenameForm({ album, onDone }: { album: AlbumSummary; onDone: (renamed: boolean) => void }) {
  const [name, setName] = useState(album.name);
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        startSaving(async () => {
          const result = await renameAlbumAction(album.id, name).catch(() => null);
          if (!result) return setError("The album couldn't be renamed.");
          if (!result.ok) return setError(result.error);
          onDone(true);
        });
      }}
      className="flex flex-col gap-4"
    >
      <TextField
        label="Name"
        value={name}
        maxLength={ALBUM_NAME_MAX}
        error={error ?? undefined}
        disabled={saving}
        autoFocus
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setName(event.target.value)}
      />
      <div className="flex justify-end gap-2">
        <Button disabled={saving} onClick={() => onDone(false)}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={saving}>
          Rename
        </Button>
      </div>
    </form>
  );
}

export function RenameAlbumDialog({ album, onDone }: { album: AlbumSummary | null; onDone: (renamed: boolean) => void }) {
  const shown = useKept(album);
  return (
    <DialogShell open={album !== null} title="Rename album" onClose={() => onDone(false)}>
      {shown ? <RenameForm key={shown.id} album={shown} onDone={onDone} /> : null}
    </DialogShell>
  );
}
