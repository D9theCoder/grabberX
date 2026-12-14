"use client";

import Link from "next/link";
import { useCallback, useMemo, useState } from "react";
import { useFavorites, useGalleryMeta, useHeld, useResume, useThumbSize } from "@/components/gallery/gallery-state";
import { MediaGrid } from "@/components/gallery/media-grid";
import { favoriteSections, fileIdOf } from "@grabberx/shared/gallery/sections";
import { formatCount } from "@grabberx/shared/lib/format";
import { postKeyOf, ROW_HEIGHT } from "@grabberx/shared/lib/gallery";
import type { FavoriteGroup, ThumbSize } from "@grabberx/shared/lib/gallery";

const SIZE_ORDER: ThumbSize[] = ["s", "m", "l"];

/** Favorite posts of every account, one section each, with the account gallery's tiles, viewer and menus. */
export function FavoritesGallery({ groups, grouped }: { groups: FavoriteGroup[]; grouped?: boolean }) {
  const [viewing, setViewing] = useState(false);
  const [size, setSize] = useThumbSize();
  const stepSize = useCallback(
    (direction: -1 | 1) => setSize(SIZE_ORDER[Math.max(0, Math.min(SIZE_ORDER.length - 1, SIZE_ORDER.indexOf(size) - direction))]!),
    [size, setSize],
  );

  const favoriteBase = useMemo(
    () =>
      new Set(
        groups.flatMap(({ account, site, items }) => items.map((item) => fileIdOf(account, postKeyOf(item, site)))),
      ),
    [groups],
  );
  const { favorites, setFavorite, problem } = useFavorites(favoriteBase);
  // Removing a star removes the tile, but not from under an open viewer, so the star can be put back there.
  const filtered = useHeld(favorites, viewing);
  const held = useHeld(groups, viewing);

  const resumeBase = useMemo(
    () =>
      Object.fromEntries(
        groups.flatMap(({ account, resume }) =>
          Object.entries(resume).map(([path, point]) => [fileIdOf(account, path), point]),
        ),
      ),
    [groups],
  );
  const { resume, saveResume } = useResume(resumeBase);
  const { dimensions, durations } = useGalleryMeta(
    useMemo(() => held.map(({ account, meta }) => ({ account, meta })), [held]),
  );
  const sections = useMemo(() => favoriteSections(held, filtered, grouped), [held, filtered, grouped]);

  return (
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
      notice={problem}
      empty="No favorites yet. Press the star on a photo or video to keep it here."
      sectionTitle={(section) => (
        <Link
          href={`/library/${encodeURIComponent(section.id)}`}
          className="rounded-sm hover:underline"
        >
          {section.title}
        </Link>
      )}
      sectionExtra={(section) => {
        const count = section.tiles.reduce((sum, tile) => sum + tile.post.items.length, 0);
        return (
          <span className="flex-none text-small text-ink-2 tabular-nums">
            {formatCount(count)} {count === 1 ? "file" : "files"}
          </span>
        );
      }}
    />
  );
}
