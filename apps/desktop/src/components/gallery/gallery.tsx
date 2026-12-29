"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { markSeenAction, recordOpenedAction } from "@/app/library/gallery-actions";
import { useFavorites, useGalleryMeta, useHeld, useResume, useThumbSize } from "@/components/gallery/gallery-state";
import { MediaGrid } from "@/components/gallery/media-grid";
import { accountSections, fileIdOf } from "@grabberx/shared/gallery/sections";
import { mediaUrl, versionOf } from "@/components/gallery/thumbnail";
import { SortToggle } from "@/components/gallery/sort-toggle";
import { FilmIcon, GridIcon, PictureIcon, SelectIcon, StarIcon } from "@/components/icons";
import { useGlass } from "@/components/look-provider";
import { Button, SwapLabel } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { formatCount } from "@grabberx/shared/lib/format";
import { coverChoices, GALLERY_FILTERS, ROW_HEIGHT, STORY_VIEWS, storyViewOf } from "@grabberx/shared/lib/gallery";
import type { AccountMarks, GalleryFilter, GalleryItem, GalleryMeta, GallerySort, StoryView, ThumbSize } from "@grabberx/shared/lib/gallery";
import type { SiteId } from "@grabberx/shared/lib/spec";
import { isStoryPath } from "@grabberx/shared/lib/stories";

export interface GalleryProps {
  account: string;
  site?: SiteId;
  /** Every media file of the account. */
  items: GalleryItem[];
  /** What the media index already knew when the page rendered, so the first layout is the real one. */
  meta: GalleryMeta;
  marks: AccountMarks;
  /** Account-relative path of the file the viewer opens on. */
  initialFile?: string;
  maxZipFiles?: number;
  maxZipBytes?: number;
  /** A post with several files is one tile (Settings). */
  grouped?: boolean;
  /** Its folder just went to the Recycle Bin with its last file. */
  removed?: boolean;
  /** In Singles: the website of each file, by its path. The page then has one section for each. */
  websites?: Record<string, string>;
}

const SIZES = [
  { value: "s", label: "Small" },
  { value: "m", label: "Medium" },
  { value: "l", label: "Large" },
];
const FILTER_ICONS: Record<GalleryFilter, ReactNode> = {
  all: <GridIcon className="size-4.5" />,
  photos: <PictureIcon className="size-4.5" />,
  videos: <FilmIcon className="size-4.5" />,
  favorites: <StarIcon className="size-4.5" />,
};
const ICON_FILTERS = GALLERY_FILTERS.map((option) => ({ ...option, icon: FILTER_ICONS[option.value] }));

const NO_FAVORITES: ReadonlySet<string> = new Set();

/** One account as a single stream of posts: filter, sort, thumbnail size, "new" and favorites. */
export function Gallery({ account, site, items, meta, marks, initialFile, maxZipFiles, maxZipBytes, grouped, removed = false, websites }: GalleryProps) {
  const glass = useGlass();
  const [filter, setFilter] = useState<GalleryFilter>("all");
  // A link to a story opens it among all of the album's files.
  const [storyView, setStoryView] = useState<StoryView | null>(initialFile !== undefined && isStoryPath(initialFile) ? "all" : null);
  const has = useMemo(() => ({ posts: items.some((item) => !isStoryPath(item.path)), stories: items.some((item) => isStoryPath(item.path)) }), [items]);
  const stories = storyViewOf(has, site, storyView);
  const [sort, setSort] = useState<GallerySort>("newest");
  const [size, setSize, stepSize] = useThumbSize();
  const [viewing, setViewing] = useState(false);
  const [seenHere, setSeenHere] = useState(0);
  const [seenProblem, setSeenProblem] = useState("");

  const favoriteBase = useMemo(
    () => new Set(marks.favorites.map((key) => fileIdOf(account, key))),
    [account, marks.favorites],
  );
  const { favorites, setFavorite, problem } = useFavorites(favoriteBase);
  const filtered = useHeld(favorites, viewing);

  const resumeBase = useMemo(
    () => Object.fromEntries(Object.entries(marks.resume).map(([path, point]) => [fileIdOf(account, path), point])),
    [account, marks.resume],
  );
  const { resume, saveResume } = useResume(resumeBase);
  const { dimensions, durations } = useGalleryMeta(useMemo(() => [{ account, meta }], [account, meta]));

  const seenAt = Math.max(marks.seenAt, seenHere);
  // Only the Favorites filter reads them: elsewhere a star must not re-sort and re-lay-out the whole account.
  const filterFavorites = filter === "favorites" ? filtered : NO_FAVORITES;
  const sections = useMemo(
    () =>
      accountSections({
        account,
        site,
        items,
        filter,
        stories: stories.view,
        sort,
        favorites: new Set([...filterFavorites].map((id) => id.slice(account.length + 1))),
        seenAt,
        seenPosts: marks.seenPosts,
        grouped,
        websites,
      }),
    [account, site, items, filter, stories.view, sort, filterFavorites, seenAt, marks.seenPosts, grouped, websites],
  );
  // Its sections are the websites, so what is new has no section of its own there.
  const fresh = useMemo(() => (websites ? items.filter((item) => item.addedAt > seenAt).length : 0), [websites, items, seenAt]);

  // From an effect, never during render, and once per visit: a refresh must not count as another one.
  const recorded = useRef("");
  useEffect(() => {
    if (recorded.current === account) return;
    recorded.current = account;
    void recordOpenedAction(account).catch(() => {});
  }, [account]);

  function markSeen() {
    setSeenProblem("");
    setSeenHere(Date.now());
    const revert = (error: string) => {
      setSeenHere(0);
      setSeenProblem(error);
    };
    markSeenAction(account).then(
      (result) => {
        if (!result.ok) revert(result.error);
      },
      () => revert("The files couldn't be marked as seen."),
    );
  }

  const newest = coverChoices(items.filter((item) => item.kind === "image"), site, (item) => item.path)[0];

  return (
    <>
    {newest ? (
      <div
        data-extension
        aria-hidden="true"
        style={{ "--cover": `url("${mediaUrl(account, "", newest.path, 480, versionOf(newest))}")` } as CSSProperties}
      />
    ) : null}
    <MediaGrid
      viewKey={`${stories.view}:${filter}:${sort}`}
      websites={websites}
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
      notice={problem || seenProblem}
      monthRail
      inset
      urlParam
      initialFileId={initialFile ? fileIdOf(account, initialFile) : undefined}
      maxZipFiles={maxZipFiles}
      maxZipBytes={maxZipBytes}
      empty={
        items.length === 0 ? (
          <>
            {removed ? "This folder is in the Recycle Bin." : "No files here yet."}{" "}
            <Link href="/library" className="underline decoration-line-strong underline-offset-4 hover:text-ink">
              Back to the library
            </Link>
          </>
        ) : (
          stories.view === "all" ? "Nothing matches this filter. Choose All to see every file." : `None of the ${stories.view} match this filter. Choose All to see every file.`
        )
      }
      toolbar={items.length === 0 ? undefined : ({ selecting, toggle }) => (
        <>
          <div className="flex flex-wrap items-center gap-3">
            {stories.offered ? (
              <Segmented
                label="Posts and stories"
                size="sm"
                value={stories.view}
                onChange={(value) => setStoryView(value as StoryView)}
                options={STORY_VIEWS}
              />
            ) : null}
            <Segmented
              label="Show"
              size="sm"
              value={filter}
              onChange={(value) => setFilter(value as GalleryFilter)}
              options={glass ? ICON_FILTERS : GALLERY_FILTERS}
            />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <SortToggle sort={sort} onSort={setSort} />
            {/* Glass keeps one row in a small window: the size is changed over the grid, as on the phone. */}
            {glass ? null : <Segmented label="Thumbnail size" size="sm" value={size} onChange={(value) => setSize(value as ThumbSize)} options={SIZES} />}
            {glass ? (
              // The word alone: no icon says "Select" by itself.
              <Button variant={selecting ? "primary" : "secondary"} aria-pressed={selecting} onClick={toggle}>
                <SwapLabel others={["Select", "Done"]}>{selecting ? "Done" : "Select"}</SwapLabel>
              </Button>
            ) : (
              <Button size="sm" variant={selecting ? "primary" : "secondary"} aria-pressed={selecting} onClick={toggle} className="h-10 shadcn:h-8">
                <SelectIcon />
                <SwapLabel others={["Select", "Done"]}>{selecting ? "Done" : "Select"}</SwapLabel>
              </Button>
            )}
          </div>
        </>
      )}
      sectionExtra={(section) => {
        if (section.month) return null;
        const count = section.tiles.reduce((sum, tile) => sum + tile.post.items.length, 0);
        return (
          <>
            <span className="flex-none text-small text-ink-2 tabular-nums">
              {formatCount(count)} {count === 1 ? "file" : "files"}
            </span>
            {section.isNew || (fresh > 0 && section.id === sections[0]?.id) ? (
              <span className="ml-auto flex flex-none items-center gap-3 text-small">
                {section.isNew ? null : <span className="text-ink-2 tabular-nums">{formatCount(fresh)} new</span>}
                <button type="button" onClick={markSeen} className="rounded-sm text-link hover:underline">
                  Mark all seen
                </button>
              </span>
            ) : null}
          </>
        );
      }}
    />
    </>
  );
}
