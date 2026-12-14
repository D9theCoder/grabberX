"use client";

import Link from "next/link";
import { useRef } from "react";
import type { LibraryRow } from "@/app/library/library-data";
import { useContextMenu } from "@/components/context-menu";
import { LibraryEnter, rememberAlbumOrigin, useCardFlip } from "@/components/gallery/album-transition";
import { HeartIcon, MoreIcon } from "@/components/icons";
import type { AccountActions } from "@/components/library/use-account-actions";
import { CoverPicture } from "@/components/library-cover";
import { formatCount } from "@grabberx/shared/lib/format";
import type { AccountCard } from "@grabberx/shared/lib/gallery";

const CARD = "group flex flex-col";
const COVER =
  "relative block aspect-square w-full overflow-hidden rounded-[10px] bg-sunken transition-[scale] duration-220 ease-out group-active:scale-[0.98] motion-reduce:group-active:scale-100";

export function LibraryCovers({
  rows,
  cards,
  stale,
  actions,
  favorites,
}: {
  rows: readonly LibraryRow[];
  cards: Record<string, AccountCard | null>;
  /** Folders the last update check found new files for, with how many. */
  stale: ReadonlyMap<string, { newFiles: number; more: boolean }>;
  actions: AccountActions;
  /** Favorite posts across the library; undefined leaves the Favorites tile out. */
  favorites?: number | null;
}) {
  const listRef = useRef<HTMLUListElement>(null);
  const menu = useContextMenu();
  useCardFlip(listRef, rows.map(({ entry }) => entry.folder).join("\0"));

  return (
    <LibraryEnter>
      <ul ref={listRef} className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(168px,calc(50%-9px)),1fr))] gap-x-4.5 gap-y-6 p-0">
        {favorites === undefined ? null : (
          <li className="min-w-0">
            <Link href="/library?view=favorites" className={CARD}>
              <span aria-hidden="true" className={COVER}>
                <HeartIcon className="absolute inset-0 m-auto size-9 text-accent" />
              </span>
              <span className="mt-2 truncate font-medium">Favorites</span>
              <span className="text-small text-ink-2 tabular-nums">
                {favorites === null ? "…" : `${formatCount(favorites)} ${favorites === 1 ? "post" : "posts"}`}
              </span>
            </Link>
          </li>
        )}
        {rows.map(({ entry }) => {
          const card = cards[entry.folder];
          const files = card ? card.images + card.videos : 0;
          const cover = card?.covers[0];
          const found = stale.get(entry.folder);
          const openMenu = (event: React.MouseEvent) => {
            event.preventDefault();
            menu.open(event, `Actions for ${entry.folder}`, actions.menuFor(entry.folder));
          };
          return (
            <li key={entry.folder} data-album-id={entry.folder} className="group/item relative min-w-0" onContextMenu={openMenu}>
              <Link
                href={`/library/${encodeURIComponent(entry.folder)}`}
                onClick={(event) => rememberAlbumOrigin(entry.folder, event.currentTarget)}
                className={CARD}
              >
                <span aria-hidden="true" data-album-cover data-cover-path={cover?.path} className={COVER}>
                  {cover ? <CoverPicture account={entry.folder} item={cover} size={480} /> : null}
                </span>
                <span className="mt-2 truncate pr-8 font-medium">{entry.folder}</span>
                <span className="truncate pr-8 text-small text-ink-2 tabular-nums">
                  {card ? `${formatCount(files)} ${files === 1 ? "file" : "files"}` : card === null ? "Couldn't be read" : "…"}
                  {card && card.newCount > 0 ? <span className="text-accent">, {formatCount(card.newCount)} new</span> : null}
                </span>
                {found ? <span className="sr-only">{formatCount(found.newFiles)} to download</span> : null}
              </Link>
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
              <button
                type="button"
                aria-label={`Actions for ${entry.folder}`}
                aria-haspopup="menu"
                onClick={openMenu}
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
