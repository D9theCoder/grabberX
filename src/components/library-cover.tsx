"use client";

import { useEffect, useState } from "react";
import type { LibraryRow } from "@/app/library/library-data";
import { mediaUrl, versionOf } from "@/components/gallery/thumbnail";
import { PlayIcon } from "@/components/icons";
import type { AccountCard, GalleryItem } from "@grabberx/shared/lib/gallery";

/**
 * Each account's card as its folder scan finishes: undefined while pending, null if it failed. A refresh keeps
 * the old card until the new one arrives.
 */
export function useAccountCards(rows: readonly LibraryRow[]): Record<string, AccountCard | null> {
  const [cards, setCards] = useState<Record<string, AccountCard | null>>({});

  useEffect(() => {
    let cancelled = false;
    for (const row of rows) {
      // A promise passed from a Server Component arrives as a Flight thenable whose `then` returns
      // undefined, so chaining onto it directly throws; Promise.resolve gives back a real promise.
      Promise.resolve(row.card)
        .then((card) => {
          if (!cancelled) setCards((current) => ({ ...current, [row.entry.folder]: card }));
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [rows]);

  return cards;
}

function Picture({ account, item, size }: { account: string; item: GalleryItem; size: 240 | 480 }) {
  const [failures, setFailures] = useState(0);
  // A video has only its poster; an image can fall back to the file itself.
  const hidden = failures > (item.kind === "image" ? 1 : 0);
  const src = failures === 0 ? mediaUrl(account, "", item.path, size, versionOf(item)) : mediaUrl(account, "", item.path);

  return (
    <>
      {item.kind === "video" ? <PlayIcon className="absolute inset-0 m-auto size-4 text-ink-2" /> : null}
      {hidden ? null : (
        // eslint-disable-next-line @next/next/no-img-element -- thumbnails come from our own route, next/image would re-encode them
        <img
          src={src}
          alt=""
          decoding="async"
          loading="lazy"
          draggable={false}
          onError={() => setFailures((count) => count + 1)}
          className="absolute inset-0 size-full object-cover"
        />
      )}
    </>
  );
}

/**
 * Fills its positioned parent. Keyed by file version, so a changed file starts over after an earlier failure. When
 * the cover changes, the old picture stays until the new one is ready, so a refresh never blinks.
 */
export function CoverPicture({ account, item, size }: { account: string; item: GalleryItem; size: 240 | 480 }) {
  const [shown, setShown] = useState({ account, item });
  const wanted = `${account}/${item.path}:${versionOf(item)}`;
  const current = `${shown.account}/${shown.item.path}:${versionOf(shown.item)}`;

  useEffect(() => {
    if (wanted === current) return;
    let cancelled = false;
    const next = new Image();
    next.src = mediaUrl(account, "", item.path, size, versionOf(item));
    const swap = () => {
      if (!cancelled) setShown({ account, item });
    };
    next.decode().then(swap, swap);
    return () => {
      cancelled = true;
    };
  }, [wanted, current, account, item, size]);

  return <Picture key={current} account={shown.account} item={shown.item} size={size} />;
}
