"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { LibraryEnter } from "@/components/gallery/album-transition";
import { GearIcon, MoreIcon, OfflineIcon } from "@/components/icons";
import { phoneAct, usePhoneAccess } from "@/components/mobile/phone/use-phone-access";
import { Notice } from "@/components/ui/notice";
import { formatCount } from "@/lib/format";
import { PHONE_PERMISSION_LABEL } from "@/lib/mobile-actions";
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
  const [note, setNote] = useState<{ tone: "info" | "danger"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const { access } = usePhoneAccess();
  useOfflineAutoSync();

  async function updateAll() {
    setBusy(true);
    setNote(null);
    const result = await phoneAct({ action: "accounts.update" });
    setBusy(false);
    if (!result.ok) {
      setNote({ tone: "danger", text: result.error });
      return;
    }
    const started = result.started ?? 0;
    const skipped = result.skipped ?? 0;
    setNote({
      tone: "info",
      text:
        started === 0
          ? "Every account is already queued or running."
          : `Queued ${formatCount(started)} ${started === 1 ? "account" : "accounts"}${skipped > 0 ? `, skipped ${formatCount(skipped)}` : ""}. Follow them in History.`,
    });
    router.refresh();
  }

  return (
    <main className={TAB_BAR_SPACE}>
      <div className={`${PHONE_HEADER} justify-end`}>
        <Link href="/m/settings" aria-label="Settings" className={HEADER_BUTTON}>
          <GearIcon className="size-6" />
        </Link>
        <button type="button" aria-label="Offline on this phone" onClick={() => setSheet(true)} className={HEADER_BUTTON}>
          <OfflineIcon className="size-6" />
        </button>
        <button type="button" aria-label="Library options" onClick={() => setMenu(true)} className={HEADER_BUTTON}>
          <MoreIcon className="size-6" strokeWidth={3} />
        </button>
      </div>
      <LibraryEnter className="px-4 pb-5">
        <h1 className="m-0 text-display">Library</h1>
        {failed ? (
          <p className="m-0 text-body text-ink-2">The library couldn&apos;t be read. Check grabberX on the PC.</p>
        ) : cards.length === 0 ? (
          <p className="m-0 text-body text-ink-2">Nothing downloaded yet.</p>
        ) : (
          <>
            <p className="mt-0.5 mb-4 text-small text-ink-2 tabular-nums">{librarySummary(cards)}</p>
            {note ? (
              <div className="mb-4">
                <Notice tone={note.tone}>{note.text}</Notice>
              </div>
            ) : null}
            <AccountCards cards={sortCards(cards, sort)} media={PC_MEDIA} />
          </>
        )}
      </LibraryEnter>
      <PhoneTabs current="library" />
      {menu ? (
        <PhoneMenu
          label="Library options"
          onClose={() => setMenu(false)}
          groups={[
            {
              title: "Sort accounts",
              items: LIBRARY_SORTS.map(({ value, label }) => ({ label, on: sort === value, press: () => setSort(value) })),
            },
            {
              title: "Library",
              items: [
                {
                  label: "Check all accounts for new files",
                  disabled: busy || cards.length === 0 || !access.canDownload,
                  hint: access.canDownload ? undefined : `Needs "${PHONE_PERMISSION_LABEL.canDownload}".`,
                  press: () => void updateAll(),
                },
                { label: "Settings", press: () => router.push("/m/settings") },
              ],
            },
          ]}
        />
      ) : null}
      {sheet ? <OfflineSheet now={now} onClose={() => setSheet(false)} /> : null}
    </main>
  );
}
