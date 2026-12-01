"use client";

import Link from "next/link";
import type { LibraryRow } from "@/app/library/library-data";
import { CoverPicture } from "@/components/library-cover";
import { cn } from "@/lib/cn";
import { formatBytes, formatCount } from "@/lib/format";
import type { AccountCard } from "@/lib/gallery";
import { siteDef } from "@/lib/sites";

const CELLS = [0, 1, 2];

export function LibraryCovers({
  rows,
  cards,
}: {
  rows: readonly LibraryRow[];
  cards: Record<string, AccountCard | null>;
}) {
  return (
    <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(232px,100%),1fr))] gap-x-5 gap-y-6 p-0">
      {rows.map(({ entry }) => {
        const card = cards[entry.folder];
        const files = card ? card.images + card.videos : 0;
        return (
          <li key={entry.folder} className="min-w-0">
            <Link href={`/library/${encodeURIComponent(entry.folder)}`} className="group flex flex-col">
              <span
                aria-hidden="true"
                className="grid aspect-4/3 grid-cols-[2fr_1fr] grid-rows-2 gap-0.5 overflow-hidden rounded-md border border-line bg-paper transition-colors duration-120 group-hover:border-ink"
              >
                {CELLS.map((cell) => {
                  const item = card?.covers[cell];
                  return (
                    <span
                      key={cell}
                      className={cn("relative min-h-0 min-w-0 overflow-hidden bg-sunken", cell === 0 && "row-span-2")}
                    >
                      {item ? <CoverPicture account={entry.folder} item={item} size={480} /> : null}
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
  );
}
