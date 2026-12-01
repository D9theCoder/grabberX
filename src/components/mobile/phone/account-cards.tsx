"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import type { PhoneMedia } from "@/components/mobile/phone/media";
import { useStored } from "@/components/mobile/phone/use-stored";
import type { GalleryItem } from "@/lib/gallery";
import { formatCount } from "@/lib/format";

export interface PhoneAccountCard {
  folder: string;
  files: number;
  bytes: number;
  newCount: number;
  openedAt?: number;
  /** The first file of up to three of the newest posts. */
  covers: GalleryItem[];
}

export type LibrarySort = "opened" | "name" | "size";

export const LIBRARY_SORTS: { value: LibrarySort; label: string }[] = [
  { value: "opened", label: "Last opened" },
  { value: "name", label: "Name" },
  { value: "size", label: "Size" },
];

export function useLibrarySort() {
  return useStored<LibrarySort>(
    "gather-m-library-sort",
    "opened",
    LIBRARY_SORTS.map((sort) => sort.value),
  );
}

export function sortCards(cards: readonly PhoneAccountCard[], sort: LibrarySort): PhoneAccountCard[] {
  const byName = (a: PhoneAccountCard, b: PhoneAccountCard) => a.folder.localeCompare(b.folder, undefined, { numeric: true });
  return [...cards].sort((a, b) => {
    if (sort === "size") return b.bytes - a.bytes || byName(a, b);
    if (sort === "opened") return (b.openedAt ?? 0) - (a.openedAt ?? 0) || byName(a, b);
    return byName(a, b);
  });
}

export function librarySummary(cards: readonly PhoneAccountCard[]): string {
  const files = cards.reduce((sum, card) => sum + card.files, 0);
  return `${formatCount(cards.length)} ${cards.length === 1 ? "account" : "accounts"}, ${formatCount(files)} ${files === 1 ? "file" : "files"}`;
}

function Cover({ card, media }: { card: PhoneAccountCard; media: PhoneMedia }) {
  return (
    <span className="grid aspect-square w-full grid-cols-[2fr_1fr] grid-rows-2 gap-0.5 overflow-hidden rounded-lg border border-line">
      {[0, 1, 2].map((slot) => {
        const item = card.covers[slot];
        return (
          <span key={slot} className={`relative min-h-0 min-w-0 overflow-hidden bg-sunken ${slot === 0 ? "row-span-2" : ""}`}>
            {item ? <media.Thumb account={card.folder} item={item} /> : null}
          </span>
        );
      })}
    </span>
  );
}

/** Two columns of cover cards. With `onOpen` a card is a button (offline view), otherwise a link. */
export function AccountCards({
  cards,
  media,
  onOpen,
}: {
  cards: PhoneAccountCard[];
  media: PhoneMedia;
  onOpen?: (folder: string) => void;
}) {
  return (
    <ul className="m-0 grid list-none grid-cols-2 gap-x-3 gap-y-4.5 p-0 sm:grid-cols-3">
      {cards.map((card) => {
        const content: ReactNode = (
          <>
            <Cover card={card} media={media} />
            <span className="mt-1.5 max-w-full truncate font-mono text-small">{card.folder}</span>
            <span className="flex gap-2 text-small text-ink-2 tabular-nums">
              <span>
                {formatCount(card.files)} {card.files === 1 ? "file" : "files"}
              </span>
              {card.newCount > 0 ? <span className="font-semibold text-ink">{formatCount(card.newCount)} new</span> : null}
            </span>
          </>
        );
        const className = "flex w-full min-w-0 flex-col text-left";
        return (
          <li key={card.folder} className="min-w-0">
            {onOpen ? (
              <button type="button" aria-label={card.folder} className={className} onClick={() => onOpen(card.folder)}>
                {content}
              </button>
            ) : (
              <Link href={`/m/${encodeURIComponent(card.folder)}`} aria-label={card.folder} className={className}>
                {content}
              </Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}
