"use client";

import { SiteTag } from "@/components/site-tag";
import { albumName } from "@grabberx/shared/lib/album-name";
import Link from "next/link";
import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";
import type { LibraryRow } from "@/app/library/library-data";
import { LibraryEnter, rememberAlbumOrigin, useCardFlip } from "@/components/gallery/album-transition";
import { AlertIcon, CheckIcon, MoreIcon, StackIcon } from "@/components/icons";
import { mixedSiteNames } from "@grabberx/shared/lib/site-split";
import { PausedMark } from "@/components/paused-mark";
import type { AccountActions } from "@/components/library/use-account-actions";
import { CoverPicture } from "@/components/library-cover";
import { cn } from "@/lib/cn";
import { libraryColumnsTemplate } from "@/lib/library-columns";
import type { LibraryColumns } from "@/lib/library-columns";
import { WHEEL_STEP_START, wheelStep } from "@/lib/motion";
import { formatCount } from "@grabberx/shared/lib/format";
import type { AlbumSummary } from "@grabberx/shared/lib/albums";
import type { AccountCard } from "@grabberx/shared/lib/gallery";

const CARD = "group flex flex-col";
const COVER =
  "relative block aspect-square w-full overflow-hidden rounded-[10px] bg-sunken transition-[scale] duration-220 ease-out group-active:scale-[0.98] motion-reduce:group-active:scale-100";

export function LibraryCovers({
  listRef,
  columns,
  onColumnsShown,
  onStep,
  rows,
  cards,
  stale,
  actions,
  albums = [],
  selected,
  onToggle,
}: {
  listRef: RefObject<HTMLUListElement | null>;
  columns: LibraryColumns;
  /** Called once a new `columns` is laid out, before it is painted. */
  onColumnsShown: () => void;
  /** Ctrl+wheel or a touchpad pinch over the grid: 1 for more across, -1 for fewer, and where the pointer is. */
  onStep: (direction: -1 | 1, point: { x: number; y: number }) => void;
  rows: readonly LibraryRow[];
  cards: Record<string, AccountCard | null>;
  /** Folders the last update check found new files for, with how many. */
  stale: ReadonlyMap<string, { newFiles: number; more: boolean }>;
  actions: AccountActions;
  /** The user's own albums, before the accounts. */
  albums?: readonly AlbumSummary[];
  /** Null while nothing is being selected: then a click opens the account. */
  selected: ReadonlySet<string> | null;
  /** Selects an account, or takes it out. Ctrl+click starts a selection. */
  onToggle: (folder: string) => void;
}) {
  useCardFlip(listRef, rows.map(({ entry }) => entry.folder).join("\0"));

  // A new column count: the cover that was held stays where it was, and the others move to their new places.
  const shownColumns = useRef(columns);
  const columnsShown = useEffectEvent(onColumnsShown);
  useLayoutEffect(() => {
    if (shownColumns.current === columns) return;
    shownColumns.current = columns;
    columnsShown();
  }, [columns]);

  const step = useEffectEvent(onStep);
  useEffect(() => {
    const element = listRef.current;
    if (!element) return;
    let state = WHEEL_STEP_START;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      const result = wheelStep(state, event, performance.now());
      state = result.state;
      if (result.step !== 0) step(result.step, { x: event.clientX, y: event.clientY });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [listRef]);

  return (
    <LibraryEnter>
      <ul
        ref={listRef}
        style={{ gridTemplateColumns: libraryColumnsTemplate(columns) }}
        className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(168px,calc(50%-9px)),1fr))] gap-x-4.5 gap-y-6 p-0"
      >
        {albums.map((album) => (
          <li key={album.id} data-user-album className="min-w-0">
            <Link href={`/library?view=album&id=${album.id}`} className={CARD}>
              <span aria-hidden="true" className={COVER}>
                <StackIcon className="absolute inset-0 m-auto size-9 text-ink-2" />
              </span>
              <span className="mt-2 truncate font-medium">{album.name}</span>
              <span className="text-small text-ink-2 tabular-nums">
                {formatCount(album.posts)} {album.posts === 1 ? "post" : "posts"}
              </span>
            </Link>
          </li>
        ))}
        {rows.map(({ entry }) => {
          const card = cards[entry.folder];
          const files = card ? card.images + card.videos : 0;
          const cover = card?.covers[0];
          const found = stale.get(entry.folder);
          return (
            <li key={entry.folder} data-album-id={entry.folder} className="group/item relative min-w-0" onContextMenu={(event) => actions.openMenu(event, entry.folder)}>
              <Link
                href={`/library/${encodeURIComponent(entry.folder)}`}
                tabIndex={selected ? -1 : undefined}
                onClick={(event) => {
                  if (event.ctrlKey || event.metaKey) {
                    event.preventDefault();
                    onToggle(entry.folder);
                  } else rememberAlbumOrigin(entry.folder, event.currentTarget);
                }}
                className={CARD}
              >
                <span aria-hidden="true" data-album-cover data-cover-path={cover?.path} className={COVER}>
                  {cover ? <CoverPicture account={entry.folder} item={cover} size={480} /> : null}
                </span>
                <span className="mt-2 flex min-w-0 items-center gap-1.5 pr-8 font-medium">
                  <span className="min-w-0 truncate">{albumName(entry)}</span>
                  <SiteTag album={entry} />
                </span>
                <span className="truncate pr-8 text-small text-ink-2 tabular-nums">
                  {card ? `${formatCount(files)} ${files === 1 ? "file" : "files"}` : card === null ? "Couldn't be read" : "…"}
                  {card && card.newCount > 0 ? <span className="text-link">, {formatCount(card.newCount)} new</span> : null}
                </span>
                {found ? <span className="sr-only">{formatCount(found.newFiles)} to download</span> : null}
                {entry.mixedSites ? <span className="sr-only">, mixed sites ({mixedSiteNames(entry.mixedSites)})</span> : null}
                {actions.isPaused(entry.folder) ? <span className="sr-only">, paused</span> : null}
              </Link>
              {actions.isPaused(entry.folder) || entry.mixedSites ? (
                <div className="absolute top-2 left-2 flex flex-col items-start gap-1">
                  {entry.mixedSites ? (
                    <button
                      type="button"
                      aria-label={`Split ${entry.folder}: mixed sites (${mixedSiteNames(entry.mixedSites)})`}
                      title={`Mixed sites (${mixedSiteNames(entry.mixedSites)}) — click to split`}
                      onClick={() => actions.split(entry.folder)}
                      className="inline-flex items-center gap-1 rounded-full bg-surface/90 px-2 py-0.5 text-small font-medium text-warn shadow-float backdrop-blur-sm hover:bg-surface"
                    >
                      <AlertIcon className="size-3.5 shrink-0" />
                      <span>Mixed</span>
                    </button>
                  ) : null}
                  {actions.isPaused(entry.folder) ? (
                    // On the cover, where it can't be missed: automatic updates and Update all skip this account.
                    <PausedMark className="pointer-events-none bg-surface/90 shadow-float backdrop-blur-sm" />
                  ) : null}
                </div>
              ) : null}
              {found ? (
                <span
                  aria-hidden="true"
                  title={`${formatCount(found.newFiles)}${found.more ? "+" : ""} to download`}
                  className="motion-pop-in pointer-events-none absolute -top-2 -right-2 flex h-5.5 min-w-5.5 items-center justify-center rounded-full bg-primary px-1.5 text-small font-semibold text-on-primary tabular-nums shadow-[0_0_0_2px_var(--color-paper)]"
                >
                  {formatCount(found.newFiles)}
                  {found.more ? "+" : ""}
                </span>
              ) : null}
              {selected ? (
                // Over the whole card, so no press on it opens anything meanwhile.
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={selected.has(entry.folder)}
                  aria-label={`Select ${entry.folder}`}
                  onClick={() => onToggle(entry.folder)}
                  className="absolute inset-0 z-10 rounded-[10px]"
                >
                  <span className="absolute inset-x-0 top-0 block aspect-square">
                    {selected.has(entry.folder) ? <span className="absolute inset-0 rounded-[10px] shadow-[inset_0_0_0_3px_var(--color-primary)]" /> : null}
                    <span
                      className={cn(
                        "absolute right-2 bottom-2 flex size-6 items-center justify-center rounded-full",
                        selected.has(entry.folder) ? "bg-primary text-on-primary" : "bg-surface/90 shadow-float",
                      )}
                    >
                      {selected.has(entry.folder) ? <CheckIcon strokeWidth={2.5} className="size-3.5" /> : null}
                    </span>
                  </span>
                </button>
              ) : null}
              <button
                type="button"
                tabIndex={selected ? -1 : undefined}
                aria-label={`Actions for ${entry.folder}`}
                aria-haspopup="menu"
                onClick={(event) => actions.openMenu(event, entry.folder)}
                className="absolute right-0 bottom-1 flex size-7 items-center justify-center rounded-full bg-fill text-ink opacity-0 group-hover/item:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
              >
                <MoreIcon strokeWidth={2.5} className="size-3.5" />
              </button>
            </li>
          );
        })}
      </ul>
    </LibraryEnter>
  );
}
