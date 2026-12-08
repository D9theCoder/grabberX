"use client";

import Link from "next/link";
import { useRef } from "react";
import type { LibraryRow } from "@/app/library/library-data";
import { LibraryEnter, rememberAlbumOrigin, useCardFlip } from "@/components/gallery/album-transition";
import { CoverPicture } from "@/components/library-cover";
import { cn } from "@/lib/cn";
import { mosaicOf } from "@/lib/cover-mosaic";
import { formatBytes, formatCount } from "@/lib/format";
import type { AccountCard } from "@/lib/gallery";
import { siteDef } from "@/lib/sites";

export function LibraryCovers({
  rows,
  cards,
  stale,
}: {
  rows: readonly LibraryRow[];
  cards: Record<string, AccountCard | null>;
  /** Folders the last update check found new files for, with the label to show. */
  stale: ReadonlyMap<string, string>;
}) {
  const listRef = useRef<HTMLUListElement>(null);
  useCardFlip(listRef, rows.map(({ entry }) => entry.folder).join("\0"));

  return (
    <LibraryEnter>
      <ul ref={listRef} className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(232px,100%),1fr))] gap-x-5 gap-y-6 p-0">
        {rows.map(({ entry }) => {
          const card = cards[entry.folder];
          const files = card ? card.images + card.videos : 0;
          const mosaic = mosaicOf(card?.covers.length);
          return (
            <li key={entry.folder} data-album-id={entry.folder} className="min-w-0">
              <Link
                href={`/library/${encodeURIComponent(entry.folder)}`}
                onClick={(event) => rememberAlbumOrigin(entry.folder, event.currentTarget)}
                className="group flex flex-col transition-transform duration-120 ease-out active:scale-[0.985] motion-reduce:active:scale-100"
              >
                <span
                  aria-hidden="true"
                  data-album-cover
                  className={cn(
                    "grid aspect-4/3 gap-0.5 overflow-hidden rounded-md border border-line bg-paper transition-colors duration-120 group-hover:border-ink",
                    mosaic.grid,
                  )}
                >
                  {mosaic.cells.map((cell) => {
                    const item = card?.covers[cell];
                    return (
                      <span
                        key={cell}
                        data-cover-path={item?.path}
                        className={cn(
                          "relative min-h-0 min-w-0 overflow-hidden bg-sunken",
                          cell === 0 && mosaic.first,
                        )}
                      >
                        {item ? (
                          <span className="block size-full transition-transform duration-250 ease-out group-hover:scale-[1.03] motion-reduce:group-hover:scale-100">
                            <CoverPicture account={entry.folder} item={item} size={480} />
                          </span>
                        ) : null}
                      </span>
                    );
                  })}
                </span>
                <span className="mt-2 flex items-baseline justify-between gap-2">
                  <span className="truncate font-mono text-label font-normal">{entry.folder}</span>
                  {card && card.newCount > 0 ? (
                    <span className="flex-none text-small font-semibold tabular-nums">{formatCount(card.newCount)} new</span>
                  ) : null}
                </span>
                <span className="flex flex-wrap gap-x-3 text-small text-ink-2 tabular-nums">
                  {entry.site ? <span>{siteDef(entry.site).label}</span> : null}
                  {stale.has(entry.folder) ? <span className="font-semibold text-ink">{stale.get(entry.folder)}</span> : null}
                  {card ? (
                    <>
                      <span>
                        {formatCount(files)} {files === 1 ? "file" : "files"}
                      </span>
                      <span>{formatBytes(card.bytes)}</span>
                    </>
                  ) : (
                    <span>{card === null ? "Couldn't be read" : "…"}</span>
                  )}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </LibraryEnter>
  );
}
