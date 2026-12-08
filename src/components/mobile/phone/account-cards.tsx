"use client";

import Link from "next/link";
import { useRef } from "react";
import type { ReactNode } from "react";
import { rememberAlbumOrigin, useCardFlip } from "@/components/gallery/album-transition";
import type { PhoneMedia } from "@/components/mobile/phone/media";
import { useStored } from "@/components/mobile/phone/use-stored";
import { mosaicOf } from "@/lib/cover-mosaic";
import type { GalleryItem } from "@/lib/gallery";
import { formatCount } from "@/lib/format";
import { albumHref } from "@/lib/phone-routes";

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
  const mosaic = mosaicOf(card.covers.length);
  return (
    <span data-album-cover className={`grid aspect-square w-full gap-0.5 overflow-hidden rounded-lg border border-line bg-paper ${mosaic.grid}`}>
      {mosaic.cells.map((slot) => {
        const item = card.covers[slot];
        return (
          <span key={slot} data-cover-path={item?.path} className={`relative min-h-0 min-w-0 overflow-hidden bg-sunken ${slot === 0 ? mosaic.first : ""}`}>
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
  const listRef = useRef<HTMLUListElement>(null);
  useCardFlip(listRef, cards.map((card) => card.folder).join("\0"));

  return (
    <ul ref={listRef} className="m-0 grid list-none grid-cols-2 gap-x-3 gap-y-4.5 p-0 sm:grid-cols-3">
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
        const className =
          "flex w-full min-w-0 flex-col text-left transition-transform duration-120 ease-out active:scale-[0.97] motion-reduce:active:scale-100";
        return (
          <li key={card.folder} data-album-id={card.folder} className="min-w-0">
            {onOpen ? (
              <button
                type="button"
                aria-label={card.folder}
                className={className}
                onClick={(event) => {
                  rememberAlbumOrigin(card.folder, event.currentTarget);
                  onOpen(card.folder);
                }}
              >
                {content}
              </button>
            ) : (
              <Link
                href={albumHref(card.folder)}
                aria-label={card.folder}
                className={className}
                onClick={(event) => rememberAlbumOrigin(card.folder, event.currentTarget)}
              >
                {content}
              </Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}
