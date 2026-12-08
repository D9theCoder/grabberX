"use client";

import { useEffect, useMemo, useState } from "react";
import { LibraryEnter } from "@/components/gallery/album-transition";
import { OFFLINE_MEDIA } from "@/components/mobile/offline-media";
import { AccountCards, librarySummary, sortCards, useLibrarySort } from "@/components/mobile/phone/account-cards";
import type { PhoneAccountCard } from "@/components/mobile/phone/account-cards";
import { AccountScreen } from "@/components/mobile/phone/account-screen";
import { FavoritesScreen } from "@/components/mobile/phone/favorites-screen";
import { PhoneTabs, TAB_BAR_SPACE } from "@/components/mobile/phone/tab-bar";
import type { PhoneTab } from "@/components/mobile/phone/tab-bar";
import { useBackLayer } from "@/components/mobile/phone/use-back-layer";
import { Button } from "@/components/ui/button";
import { useNow } from "@/components/use-now";
import { postKeyOf, sortPosts, toPosts } from "@/lib/gallery";
import type { FavoriteGroup, GalleryItem } from "@/lib/gallery";
import { formatRelative } from "@/lib/format";
import { offlineRelPath } from "@/lib/offline";
import type { OfflineIndexAccount, OfflineIndexFile } from "@/lib/offline";
import { getOfflineDb } from "@/lib/offline-db";
import type { OfflineSyncMeta } from "@/lib/offline-db";

interface Stored {
  meta: OfflineSyncMeta | null;
  accounts: OfflineIndexAccount[];
  files: OfflineIndexFile[];
}

interface OfflineAccount {
  info: OfflineIndexAccount;
  items: GalleryItem[];
  durations: Record<string, number>;
}

function safeFromPath(raw: string | null): string {
  if (!raw || !raw.startsWith("/m") || raw.startsWith("//")) return "/m";
  return raw;
}

function groupByAccount({ accounts, files }: Stored): OfflineAccount[] {
  const byFolder = new Map<string, OfflineAccount>(
    accounts.map((info) => [info.folder, { info, items: [], durations: {} }]),
  );
  for (const file of files) {
    const account = byFolder.get(file.account);
    if (!account) continue;
    const path = offlineRelPath(file.folder, file.filename);
    account.items.push({
      path,
      name: file.filename,
      size: file.size,
      mtimeMs: file.mtime,
      addedAt: file.mtime,
      kind: file.kind,
    });
    if (file.duration !== undefined) account.durations[path] = file.duration;
  }
  return [...byFolder.values()];
}

function cardOf({ info, items }: OfflineAccount): PhoneAccountCard {
  return {
    folder: info.folder,
    files: items.length,
    bytes: items.reduce((sum, item) => sum + item.size, 0),
    newCount: 0,
    covers: sortPosts(toPosts(items, info.site), "newest")
      .slice(0, 3)
      .map((post) => post.items[0]!),
  };
}

function favoriteGroups(accounts: readonly OfflineAccount[]): FavoriteGroup[] {
  return accounts.flatMap(({ info, items, durations }) => {
    const keys = new Set(info.favorites);
    const kept = items.filter((item) => keys.has(postKeyOf(item, info.site)));
    if (kept.length === 0) return [];
    return [
      {
        account: info.folder,
        ...(info.site ? { site: info.site } : {}),
        items: kept,
        meta: { dimensions: {}, durations },
        resume: {},
      },
    ];
  });
}

/**
 * The library as this phone saved it, for when the PC can't be reached. Everything is read from storage, and
 * moving around stays on this one page.
 */
export function OfflineGallery() {
  const now = useNow(true, 30_000);
  const [stored, setStored] = useState<Stored | null>(null);
  const [tab, setTab] = useState<PhoneTab>("library");
  const [selected, setSelected] = useState<string | null>(null);
  const [online, setOnline] = useState(true);
  const [pcUnreachable, setPcUnreachable] = useState(false);
  const [fromPath, setFromPath] = useState("/m");
  const [sort] = useLibrarySort();

  useEffect(() => {
    setOnline(window.navigator.onLine);
    const params = new URLSearchParams(window.location.search);
    setFromPath(safeFromPath(params.get("from")));
    setPcUnreachable(params.get("offline") === "1");
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const db = getOfflineDb();
    void Promise.all([db.getMeta(), db.listAccounts(), db.listFiles()])
      .then(([meta, accounts, files]) => ({ meta, accounts, files }))
      .catch(() => ({ meta: null, accounts: [], files: [] }))
      .then((result) => {
        if (!cancelled) setStored(result);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const accounts = useMemo(() => (stored ? groupByAccount(stored) : []), [stored]);
  const groups = useMemo(() => favoriteGroups(accounts), [accounts]);
  const cards = useMemo(() => accounts.map(cardOf), [accounts]);
  const account = accounts.find((entry) => entry.info.folder === selected);
  useBackLayer(account !== undefined, () => setSelected(null));

  const reconnect = () => window.location.assign(fromPath);

  if (!stored) {
    return (
      <main className="px-4 pt-[calc(env(safe-area-inset-top)+2rem)]">
        <p className="m-0 text-body text-ink-2">Loading offline library…</p>
      </main>
    );
  }

  const isOffline = !online || pcUnreachable;
  const meta = stored.meta;
  if (!meta?.enabled || accounts.length === 0) {
    return (
      <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center gap-3 px-6 py-8">
        <h1 className="m-0 text-display">{isOffline ? "Can’t reach your PC" : "Offline library"}</h1>
        <p className="m-0 text-body text-ink-2">
          {isOffline
            ? "Check that grabberX is open on your PC with sharing turned on (Settings → Phones), and that this phone is on the same network."
            : "Nothing is saved on this phone yet. Turn on offline sync in PC Settings → Offline, then open the Library with your PC on. This phone saves it by itself."}
        </p>
        <div className="pt-1">
          <Button variant="primary" className="min-h-11" onClick={reconnect}>
            {isOffline ? "Try again" : "Back to library"}
          </Button>
        </div>
      </main>
    );
  }

  const syncedAgo = now > 0 ? formatRelative(new Date(meta.lastSyncedAt).toISOString(), new Date(now)) : "";
  const banner = (
    <div
      role="status"
      aria-live="polite"
      className="mx-4 mb-2 flex items-center justify-between gap-2 rounded-lg bg-sunken pl-3.5 text-small text-ink-2"
    >
      <span>
        {isOffline ? "Offline" : "Offline copy"}, last synced {syncedAgo || "recently"}
      </span>
      <button type="button" onClick={reconnect} className="min-h-11 px-3.5 text-accent active:opacity-50">
        {isOffline ? "Try again" : "Live library"}
      </button>
    </div>
  );
  const onTab = (next: PhoneTab) => {
    setTab(next);
    setSelected(null);
  };

  if (account) {
    return (
      <AccountScreen
        key={account.info.folder}
        account={account.info.folder}
        site={account.info.site}
        items={account.items}
        durations={account.durations}
        favoriteKeys={account.info.favorites ?? []}
        media={OFFLINE_MEDIA}
        maxZipFiles={0}
        maxZipBytes={0}
        offline={{ banner, onBack: () => setSelected(null), onTab }}
      />
    );
  }

  if (tab === "favorites") {
    return <FavoritesScreen groups={groups} media={OFFLINE_MEDIA} offline={{ banner, onAccount: setSelected, onTab }} />;
  }

  return (
    <main className={TAB_BAR_SPACE}>
      <div className="pt-[calc(env(safe-area-inset-top)+0.5rem)]">{banner}</div>
      <LibraryEnter className="px-4 pt-2 pb-5">
        <h1 className="m-0 text-display">Library</h1>
        <p className="mt-0.5 mb-4 text-small text-ink-2 tabular-nums">{librarySummary(cards)}</p>
        <AccountCards cards={sortCards(cards, sort)} media={OFFLINE_MEDIA} onOpen={setSelected} />
      </LibraryEnter>
      <PhoneTabs current="library" onSelect={onTab} />
    </main>
  );
}
