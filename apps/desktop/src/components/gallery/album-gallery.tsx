"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { changeAlbumAction, deleteAlbumAction } from "@/app/library/gallery-actions";
import { RenameAlbumDialog } from "@/components/gallery/album-dialogs";
import { ConfirmDelete } from "@/components/gallery/confirm-delete";
import { useFavorites, useGalleryMeta, useHeld, useResume, useThumbSize } from "@/components/gallery/gallery-state";
import { MediaGrid } from "@/components/gallery/media-grid";
import { Button } from "@/components/ui/button";
import { favoriteSections, fileIdOf } from "@grabberx/shared/gallery/sections";
import type { AlbumPost, AlbumSummary } from "@grabberx/shared/lib/albums";
import { formatCount } from "@grabberx/shared/lib/format";
import { postKeyOf, ROW_HEIGHT } from "@grabberx/shared/lib/gallery";
import type { FavoriteGroup } from "@grabberx/shared/lib/gallery";

/** One of the user's albums: its posts from every account, one section each, with the gallery's tiles and viewer. */
export function AlbumGallery({ album, groups, ids, grouped }: { album: AlbumSummary; groups: FavoriteGroup[]; ids: string[]; grouped?: boolean }) {
  const router = useRouter();
  const [viewing, setViewing] = useState(false);
  const [size, , stepSize] = useThumbSize();
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, startBusy] = useTransition();
  const [problem, setProblem] = useState<string | undefined>();
  // Posts taken out on this page, gone from it at once; the server's list catches up on refresh.
  const [taken, setTaken] = useState<ReadonlySet<string>>(new Set());

  const favoriteBase = useMemo(
    () => new Set(groups.flatMap(({ account, site, items }) => items.map((item) => fileIdOf(account, postKeyOf(item, site))))),
    [groups],
  );
  const { favorites, setFavorite, problem: favoriteProblem } = useFavorites(favoriteBase);
  const inAlbum = useMemo(() => new Set(ids.filter((id) => !taken.has(id))), [ids, taken]);
  // Not from under an open viewer, as with favorites.
  const shownIds = useHeld(inAlbum, viewing);
  const held = useHeld(groups, viewing);

  const resumeBase = useMemo(
    () => Object.fromEntries(groups.flatMap(({ account, resume }) => Object.entries(resume).map(([path, point]) => [fileIdOf(account, path), point]))),
    [groups],
  );
  const { resume, saveResume } = useResume(resumeBase);
  const { dimensions, durations } = useGalleryMeta(useMemo(() => held.map(({ account, meta }) => ({ account, meta })), [held]));
  const sections = useMemo(() => favoriteSections(held, shownIds, grouped), [held, shownIds, grouped]);
  const count = inAlbum.size;

  function remove(posts: AlbumPost[]) {
    if (posts.length === 0) return;
    const gone = posts.map((post) => fileIdOf(post.account, post.key));
    setTaken((current) => new Set([...current, ...gone]));
    void changeAlbumAction(album.id, posts, false)
      .then((result) => {
        if (!result.ok) throw new Error(result.error);
        setProblem(undefined);
        router.refresh();
      })
      .catch((error: unknown) => {
        setTaken((current) => new Set([...current].filter((id) => !gone.includes(id))));
        setProblem(error instanceof Error && error.message ? error.message : "The album couldn't be changed.");
      });
  }

  function confirmDelete() {
    startBusy(async () => {
      const result = await deleteAlbumAction(album.id).catch(() => null);
      if (!result?.ok) {
        setDeleting(false);
        setProblem(result?.error ?? "The album couldn't be deleted.");
        return;
      }
      router.push("/library");
    });
  }

  return (
    <>
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <h1 className="m-0 truncate text-display">{album.name}</h1>
          <p className="m-0 text-small text-ink-2 tabular-nums">
            {formatCount(count)} {count === 1 ? "post" : "posts"}
          </p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" onClick={() => setRenaming(true)}>
            Rename
          </Button>
          <Button size="sm" variant="danger" onClick={() => setDeleting(true)}>
            Delete album
          </Button>
        </div>
      </div>
      <MediaGrid
        sections={sections}
        dimensions={dimensions}
        durations={durations}
        resume={resume}
        favorites={favorites}
        rowHeight={ROW_HEIGHT[size]}
        onStepSize={stepSize}
        onFavorite={setFavorite}
        onResume={saveResume}
        onViewingChange={setViewing}
        onRemoveFromAlbum={remove}
        notice={problem ?? favoriteProblem}
        empty="Nothing in this album yet. Select files in any account, then choose Add to album."
        sectionTitle={(section) => (
          <Link href={`/library/${encodeURIComponent(section.id)}`} className="rounded-sm hover:underline">
            {section.title}
          </Link>
        )}
        sectionExtra={(section) => {
          const files = section.tiles.reduce((sum, tile) => sum + tile.post.items.length, 0);
          return (
            <span className="flex-none text-small text-ink-2 tabular-nums">
              {formatCount(files)} {files === 1 ? "file" : "files"}
            </span>
          );
        }}
      />
      <RenameAlbumDialog
        album={renaming ? album : null}
        onDone={(renamed) => {
          setRenaming(false);
          if (renamed) router.refresh();
        }}
      />
      <ConfirmDelete
        open={deleting}
        title={`Delete ${album.name}?`}
        body="Only the album goes. Its files stay in their accounts, and favorites stay as they are."
        busy={busy}
        tone="page"
        onCancel={() => setDeleting(false)}
        onConfirm={confirmDelete}
      />
    </>
  );
}
