"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { accountSections, fileIdOf, tileIds, viewerFiles } from "@/components/gallery/sections";
import { BackIcon, DownloadIcon, MoreIcon, StarIcon } from "@/components/icons";
import { startPhoneDownload, zipProblem } from "@/components/mobile/phone/download";
import { PhoneGrid } from "@/components/mobile/phone/grid";
import type { PhoneGridHandle } from "@/components/mobile/phone/grid";
import { COLUMN_CHOICES } from "@/components/mobile/phone/grid-layout";
import { PC_MEDIA, pcThumbUrl } from "@/components/mobile/phone/media";
import type { PhoneMedia } from "@/components/mobile/phone/media";
import { PhoneMenu } from "@/components/mobile/phone/menu";
import { PhoneTabs, TAB_BAR_SPACE } from "@/components/mobile/phone/tab-bar";
import type { PhoneTab } from "@/components/mobile/phone/tab-bar";
import { useBackLayer } from "@/components/mobile/phone/use-back-layer";
import { usePhoneFavorites } from "@/components/mobile/phone/use-favorites";
import { useStored } from "@/components/mobile/phone/use-stored";
import { useViewerPosition } from "@/components/mobile/phone/use-viewer-position";
import { PhoneViewer } from "@/components/mobile/phone/viewer";
import type { GalleryFilter, GalleryItem, GallerySort } from "@/lib/gallery";
import { formatBytes, formatCount } from "@/lib/format";
import { cn } from "@/lib/cn";
import { siteDef } from "@/lib/sites";
import type { SiteId } from "@/lib/spec";

export const TEXT_BUTTON =
  "inline-flex min-h-11 items-center gap-0.5 px-3 text-body font-semibold disabled:cursor-not-allowed disabled:text-ink-3";
export const PHONE_HEADER =
  "sticky top-0 z-20 flex min-h-[calc(env(safe-area-inset-top)+3.25rem)] items-center gap-1 bg-paper px-1 pt-[env(safe-area-inset-top)]";
export const BELOW_HEADER = "calc(env(safe-area-inset-top) + 3.25rem)";

const FILTERS: { value: GalleryFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "photos", label: "Photos" },
  { value: "videos", label: "Videos" },
  { value: "favorites", label: "Favorites" },
];
const SORTS: { value: GallerySort; label: string }[] = [
  { value: "newest", label: "Newest" },
  { value: "oldest", label: "Oldest" },
];

export interface AccountScreenProps {
  account: string;
  site?: SiteId;
  items: GalleryItem[];
  /** Keyed by item path. */
  durations: Record<string, number>;
  favoriteKeys: string[];
  /** Defaults to the files on the PC. */
  media?: PhoneMedia;
  maxZipFiles: number;
  maxZipBytes: number;
  /** The offline view: no downloading or changing favorites, and navigation stays on the page. */
  offline?: { banner: ReactNode; onBack: () => void; onTab: (tab: PhoneTab) => void };
}

export function AccountScreen({
  account,
  site,
  items,
  durations,
  favoriteKeys,
  media = PC_MEDIA,
  maxZipFiles,
  maxZipBytes,
  offline,
}: AccountScreenProps) {
  const [filter, setFilter] = useState<GalleryFilter>("all");
  const [sort, setSort] = useState<GallerySort>("newest");
  const [columns, setColumns] = useStored<number>("gather-m-columns", 3, COLUMN_CHOICES);
  const [menu, setMenu] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const { favorites, change, problem } = usePhoneFavorites(
    items,
    favoriteKeys.map((key) => fileIdOf(account, key)),
    !offline,
  );

  const keys = useMemo(
    () => new Set([...favorites].map((id) => id.slice(account.length + 1))),
    [favorites, account],
  );
  const sections = useMemo(
    () =>
      accountSections({
        account,
        site,
        items,
        filter,
        sort,
        favorites: keys,
        // The phone only reads what the PC has marked as seen, so it has no "new" section of its own.
        seenAt: Number.MAX_SAFE_INTEGER,
      }),
    [account, site, items, filter, sort, keys],
  );
  const files = useMemo(() => viewerFiles(sections), [sections]);
  const tiles = useMemo(() => sections.flatMap((section) => section.tiles), [sections]);
  const viewer = useViewerPosition(files);
  const gridHandle = useRef<PhoneGridHandle>(null);
  const hero = useMemo(
    () => ({
      open: (file: { tile: number }) => gridHandle.current?.tileTarget(file.tile) ?? null,
      close: async (file: { tile: number }) => (await gridHandle.current?.revealTile(file.tile)) ?? null,
    }),
    [],
  );
  const idDurations = useMemo(
    () => Object.fromEntries(Object.entries(durations).map(([path, value]) => [fileIdOf(account, path), value])),
    [account, durations],
  );

  const stopSelecting = useCallback(() => {
    setSelecting(false);
    setSelected(new Set());
  }, []);
  useBackLayer(selecting, stopSelecting);

  // A file that left the view leaves the selection too.
  useEffect(() => {
    setSelected((current) => {
      if (current.size === 0) return current;
      const shown = new Set(files.map((file) => file.id));
      const kept = [...current].filter((id) => shown.has(id));
      return kept.length === current.size ? current : new Set(kept);
    });
  }, [files]);

  const chosenTiles = tiles.filter((tile) => tileIds(tile).every((id) => selected.has(id)));
  const chosenFiles = files.filter((file) => selected.has(file.id));
  const tooBig = zipProblem(
    chosenFiles.map((file) => file.item),
    maxZipFiles,
    maxZipBytes,
  );
  const bytes = items.reduce((sum, item) => sum + item.size, 0);
  const back = (
    <>
      <BackIcon className="size-6" />
      Library
    </>
  );

  return (
    <main className={selecting ? "pb-[calc(env(safe-area-inset-bottom)+5rem)]" : TAB_BAR_SPACE}>
      <div className={`${PHONE_HEADER} justify-between`}>
        {selecting ? (
          <div key="selecting" className="motion-fade-in flex w-full items-center justify-between">
            <button type="button" className={TEXT_BUTTON} onClick={stopSelecting}>
              Cancel
            </button>
            <button type="button" className={TEXT_BUTTON} onClick={() => setSelected(new Set(files.map((file) => file.id)))}>
              Select all
            </button>
          </div>
        ) : (
          <div key="browsing" className="motion-fade-in flex w-full items-center justify-between">
            {offline ? (
              <button type="button" className={TEXT_BUTTON} onClick={offline.onBack}>
                {back}
              </button>
            ) : (
              <Link href="/m" className={TEXT_BUTTON}>
                {back}
              </Link>
            )}
            <span className="flex">
              <button type="button" className={TEXT_BUTTON} onClick={() => setSelecting(true)} disabled={files.length === 0}>
                Select
              </button>
              <button
                type="button"
                aria-label="Filter and sort"
                onClick={() => setMenu(true)}
                className="inline-flex size-11 items-center justify-center rounded-md"
              >
                <MoreIcon className="size-6" strokeWidth={3} />
              </button>
            </span>
          </div>
        )}
      </div>

      <div className="px-4 pb-1.5">
        <h1 className="m-0 font-mono text-[24px] leading-8 font-normal">
          <span className="min-w-0 truncate">{account}</span>
        </h1>
        <p className="m-0 flex flex-wrap gap-x-3 text-small text-ink-2 tabular-nums">
          {site ? <span>{siteDef(site).label}</span> : null}
          <span>
            {formatCount(items.length)} {items.length === 1 ? "file" : "files"}
          </span>
          <span>{formatBytes(bytes)}</span>
        </p>
        {problem ? (
          <p role="alert" className="mt-1 mb-0 text-small text-danger">
            {problem}
          </p>
        ) : null}
      </div>
      {offline?.banner}

      {items.length === 0 ? (
        <p className="m-4 text-body text-ink-2">No files here yet.</p>
      ) : files.length === 0 ? (
        <p className="m-4 text-body text-ink-2">Nothing matches this filter. Choose All to see every file.</p>
      ) : (
        <PhoneGrid
          sections={sections}
          columns={columns}
          onColumns={setColumns}
          handle={gridHandle}
          media={media}
          durations={idDurations}
          favorites={favorites}
          headerTop={BELOW_HEADER}
          onOpen={(tile) => viewer.open(files.findIndex((file) => file.tile === tile))}
          selection={{ selecting, selected, start: () => setSelecting(true), change: setSelected }}
        />
      )}

      <div
        role="toolbar"
        aria-label="Selection"
        aria-hidden={!selecting || undefined}
        inert={!selecting}
        className={cn(
          "fixed inset-x-0 bottom-0 z-30 border-t border-line bg-paper px-2 pt-1 pb-[max(0.5rem,env(safe-area-inset-bottom))] transition-transform duration-250 ease-out",
          !selecting && "translate-y-full",
        )}
      >
        {tooBig ? (
          <p role="alert" className="mt-1 mb-0 text-center text-small text-danger">
            {tooBig}
          </p>
        ) : null}
        <div className="grid min-h-14 grid-cols-[1fr_auto_1fr] items-center">
          <button
            type="button"
            className={`${TEXT_BUTTON} gap-1.5 justify-self-start`}
            disabled={Boolean(offline) || chosenFiles.length === 0 || tooBig !== ""}
            onClick={() => startPhoneDownload(chosenFiles)}
          >
            <DownloadIcon className="size-6" />
            Download
          </button>
          <span aria-live="polite" className="text-small font-semibold tabular-nums">
            {chosenTiles.length === 0 ? "Select items" : `${formatCount(chosenTiles.length)} selected`}
          </span>
          <button
            type="button"
            className={`${TEXT_BUTTON} gap-1.5 justify-self-end`}
            disabled={!change || chosenTiles.length === 0}
            onClick={() => {
              void change?.(
                account,
                chosenTiles.map((tile) => tile.post.key),
                true,
              );
              stopSelecting();
            }}
          >
            <StarIcon className="size-6" />
            Favorite
          </button>
        </div>
      </div>
      <PhoneTabs current="library" onSelect={offline?.onTab} hidden={selecting} />

      {menu ? (
        <PhoneMenu
          label="Filter and sort"
          onClose={() => setMenu(false)}
          groups={[
            {
              title: "Show",
              items: FILTERS.map(({ value, label }) => ({ label, on: filter === value, press: () => setFilter(value) })),
            },
            {
              title: "Sort by",
              items: SORTS.map(({ value, label }) => ({ label, on: sort === value, press: () => setSort(value) })),
            },
            {
              title: "Across the screen",
              items: COLUMN_CHOICES.map((value) => ({
                label: `${value} across`,
                on: columns === value,
                press: () => setColumns(value),
              })),
            },
          ]}
        />
      ) : null}

      {viewer.index >= 0 ? (
        <PhoneViewer
          files={files}
          index={viewer.index}
          media={media}
          favorites={favorites}
          onIndex={viewer.open}
          onClose={viewer.close}
          closing={viewer.closing}
          onExited={viewer.exited}
          hero={hero}
          thumbUrl={media === PC_MEDIA ? pcThumbUrl : undefined}
          onDownload={offline ? undefined : (file) => startPhoneDownload([file])}
          onFavorite={change ? (file, on) => void change(file.account, [file.postKey], on) : undefined}
        />
      ) : null}
    </main>
  );
}
