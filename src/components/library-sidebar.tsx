"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { LibraryRow } from "@/app/library/library-data";
import { GridIcon, StarIcon } from "@/components/icons";
import { CoverPicture, useAccountCards } from "@/components/library-cover";
import { TextField } from "@/components/ui/text-field";
import { cn } from "@/lib/cn";
import { formatBytes, formatCount } from "@/lib/format";

const NO_ROWS: LibraryRow[] = [];

function Entry({
  href,
  current,
  count,
  children,
}: {
  href: string;
  current: boolean;
  count: string;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      aria-current={current ? "page" : undefined}
      className={cn(
        "flex h-10 flex-none items-center gap-2.5 rounded-md px-2 text-label transition-colors duration-120",
        current ? "bg-ink text-on-ink" : "text-ink hover:bg-sunken",
      )}
    >
      {children}
      <span className={cn("flex-none text-small font-normal tabular-nums", !current && "text-ink-2")}>{count}</span>
    </Link>
  );
}

/**
 * The sidebar sticks to the top of the window, but until the top bar has scrolled away it starts below it.
 * Its height follows, so the sizes at the bottom are always on screen.
 */
function useFillWindow() {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const fit = () => {
      const element = ref.current;
      if (!element) return;
      element.style.height = `${window.innerHeight - Math.max(0, element.getBoundingClientRect().top)}px`;
    };
    fit();
    window.addEventListener("scroll", fit, { passive: true });
    window.addEventListener("resize", fit);
    return () => {
      window.removeEventListener("scroll", fit);
      window.removeEventListener("resize", fit);
    };
  }, []);
  return ref;
}

export function LibrarySidebar({ data }: { data: Promise<LibraryRow[]> }) {
  const [rows, setRows] = useState<LibraryRow[] | null>(null);
  const [query, setQuery] = useState("");
  const cards = useAccountCards(rows ?? NO_ROWS);
  const ref = useFillWindow();
  const pathname = usePathname();
  const favoritesView = useSearchParams().get("view") === "favorites";
  const openAccount = pathname.split("/")[2]?.toLowerCase();
  const router = useRouter();
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
      const target = event.target as Element | null;
      if (target?.closest("input, textarea, select, [contenteditable='true'], [role='dialog']")) return;
      event.preventDefault();
      search.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.resolve(data)
      .then((loaded) => {
        if (!cancelled) setRows(loaded);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [data]);

  const needle = query.trim().toLowerCase();
  const shown = (rows ?? []).filter((row) => row.entry.folder.toLowerCase().includes(needle));
  const complete = rows !== null && rows.every((row) => cards[row.entry.folder] !== undefined);
  let bytes = 0;
  let videoBytes = 0;
  let favorites = 0;
  for (const row of rows ?? []) {
    const card = cards[row.entry.folder];
    if (!card) continue;
    bytes += card.bytes;
    videoBytes += card.videoBytes;
    favorites += card.favoriteCount;
  }

  return (
    <aside ref={ref} aria-label="Accounts" className="sticky top-0 flex h-[calc(100dvh-var(--spacing)*14-1px)] flex-col">
      <nav aria-label="Library views" className="flex flex-col gap-0.5 p-3">
        <Entry
          href="/library"
          current={pathname === "/library" && !favoritesView}
          count={rows ? formatCount(rows.length) : "…"}
        >
          <GridIcon className="size-4 flex-none" />
          <span className="flex-1">All accounts</span>
        </Entry>
        <Entry
          href="/library?view=favorites"
          current={pathname === "/library" && favoritesView}
          count={complete ? formatCount(favorites) : "…"}
        >
          <StarIcon className="size-4 flex-none" />
          <span className="flex-1">Favorites</span>
        </Entry>
      </nav>
      <div className="border-t border-line px-3 pt-3 pb-2">
        <TextField
          label="Find an account"
          ref={search}
          placeholder="username  ( / )"
          mono
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setQuery("");
              event.currentTarget.blur();
            }
            const first = needle ? shown[0] : undefined;
            if (event.key === "Enter" && first) {
              setQuery("");
              event.currentTarget.blur();
              router.push(`/library/${encodeURIComponent(first.entry.folder)}`);
            }
          }}
        />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3 pb-3 [scrollbar-width:thin]">
        {shown.map(({ entry }) => {
          const card = cards[entry.folder];
          const fresh = card?.newCount ?? 0;
          return (
            <Entry
              key={entry.folder}
              href={`/library/${encodeURIComponent(entry.folder)}`}
              current={openAccount === entry.folder.toLowerCase()}
              count={card ? formatCount(card.images + card.videos) : card === null ? "—" : "…"}
            >
              <span aria-hidden="true" className="relative size-7 flex-none overflow-hidden rounded-sm bg-sunken">
                {card?.covers[0] ? <CoverPicture account={entry.folder} item={card.covers[0]} size={240} /> : null}
              </span>
              <span className="min-w-0 flex-1 truncate font-mono text-code">{entry.folder}</span>
              {fresh > 0 ? (
                <span title={`${formatCount(fresh)} new`} className="size-1.5 flex-none rounded-full bg-current">
                  <span className="sr-only">{formatCount(fresh)} new</span>
                </span>
              ) : null}
            </Entry>
          );
        })}
        {rows && rows.length > 0 && shown.length === 0 ? (
          <p className="m-2 text-small text-ink-2">No account has that name.</p>
        ) : null}
      </div>
      <div className="flex flex-col gap-2 border-t border-line px-5 pt-3 pb-4 text-small tabular-nums">
        <span>{complete ? `${formatBytes(bytes)} on this PC` : "Adding up sizes…"}</span>
        <span aria-hidden="true" className="flex h-1.5 gap-0.5">
          {complete && bytes > 0 ? (
            <>
              <span className="rounded-sm bg-ink" style={{ width: `${(videoBytes / bytes) * 100}%` }} />
              <span className="flex-1 rounded-sm bg-line-strong" />
            </>
          ) : (
            <span className="flex-1 rounded-sm bg-sunken" />
          )}
        </span>
        <span className="flex flex-wrap justify-between gap-x-2 text-ink-2">
          <span>Videos {complete ? formatBytes(videoBytes) : "…"}</span>
          <span>Photos {complete ? formatBytes(bytes - videoBytes) : "…"}</span>
        </span>
      </div>
    </aside>
  );
}
