"use client";

import { useMemo } from "react";
import type { LibraryRow } from "@/app/library/library-data";
import { useAccountCards } from "@/components/library-cover";
import type { GalleryItem } from "@grabberx/shared/lib/gallery";
import type { SiteId } from "@grabberx/shared/lib/spec";

export interface LibraryAccount {
  folder: string;
  site?: SiteId;
  /** Where it is known: a folder can have another name than its account. */
  account?: string;
  lastRunAt?: string;
  /** Undefined until the folder has been read. */
  files?: number;
  newCount: number;
  cover?: GalleryItem;
}

/** The library as the Download page uses it: for suggestions and recent covers, newest first. */
export function useLibraryAccounts(rows: readonly LibraryRow[]): LibraryAccount[] {
  const cards = useAccountCards(rows);
  return useMemo(
    () =>
      rows
        .map(({ entry }) => {
          const card = cards[entry.folder];
          return {
            folder: entry.folder,
            site: entry.site,
            account: entry.account,
            lastRunAt: entry.lastRunAt,
            files: card ? card.images + card.videos : undefined,
            newCount: card?.newCount ?? 0,
            cover: card?.covers[0],
          };
        })
        .sort((a, b) => (b.lastRunAt ?? "").localeCompare(a.lastRunAt ?? "")),
    [rows, cards],
  );
}
