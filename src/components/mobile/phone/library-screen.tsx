"use client";

import { useState } from "react";
import { MoreIcon, OfflineIcon } from "@/components/icons";
import { OfflineSheet, useOfflineAutoSync } from "@/components/mobile/offline-sheet";
import {
  AccountCards,
  LIBRARY_SORTS,
  librarySummary,
  sortCards,
  useLibrarySort,
} from "@/components/mobile/phone/account-cards";
import type { PhoneAccountCard } from "@/components/mobile/phone/account-cards";
import { PHONE_HEADER } from "@/components/mobile/phone/account-screen";
import { PC_MEDIA } from "@/components/mobile/phone/media";
import { PhoneMenu } from "@/components/mobile/phone/menu";
import { PhoneTabs, TAB_BAR_SPACE } from "@/components/mobile/phone/tab-bar";

const HEADER_BUTTON = "inline-flex size-11 items-center justify-center rounded-md";

export function LibraryScreen({ cards, failed, now }: { cards: PhoneAccountCard[]; failed: boolean; now: number }) {
  const [sort, setSort] = useLibrarySort();
  const [menu, setMenu] = useState(false);
  const [sheet, setSheet] = useState(false);
  useOfflineAutoSync();

  return (
    <main className={TAB_BAR_SPACE}>
      <div className={`${PHONE_HEADER} justify-end`}>
        <button type="button" aria-label="Offline on this phone" onClick={() => setSheet(true)} className={HEADER_BUTTON}>
          <OfflineIcon className="size-6" />
        </button>
        <button type="button" aria-label="Sort accounts" onClick={() => setMenu(true)} className={HEADER_BUTTON}>
          <MoreIcon className="size-6" strokeWidth={3} />
        </button>
      </div>
      <div className="px-4 pb-5">
        <h1 className="m-0 text-display">Library</h1>
        {failed ? (
          <p className="m-0 text-body text-ink-2">The library couldn&apos;t be read. Check grabberX on the PC.</p>
        ) : cards.length === 0 ? (
          <p className="m-0 text-body text-ink-2">Nothing downloaded yet.</p>
        ) : (
          <>
            <p className="mt-0.5 mb-4 text-small text-ink-2 tabular-nums">{librarySummary(cards)}</p>
            <AccountCards cards={sortCards(cards, sort)} media={PC_MEDIA} />
          </>
        )}
      </div>
      <PhoneTabs current="library" />
      {menu ? (
        <PhoneMenu
          label="Sort accounts"
          onClose={() => setMenu(false)}
          groups={[
            {
              title: "Sort accounts",
              items: LIBRARY_SORTS.map(({ value, label }) => ({ label, on: sort === value, press: () => setSort(value) })),
            },
          ]}
        />
      ) : null}
      {sheet ? <OfflineSheet now={now} onClose={() => setSheet(false)} /> : null}
    </main>
  );
}
