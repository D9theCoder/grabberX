"use client";

import Link from "next/link";
import type { LibraryAccount } from "@/components/download/use-library-accounts";
import { CoverPicture } from "@/components/library-cover";
import { formatCount, formatRelative } from "@grabberx/shared/lib/format";

const SHOWN = 5;

const TILE = "group flex min-w-0 flex-col text-left";

function Tile({ account, now }: { account: LibraryAccount; now: number }) {
  const updated = account.lastRunAt ? formatRelative(account.lastRunAt, new Date(now)) : "";
  return (
    <>
      <span data-recent-cover className="relative block aspect-square w-full overflow-hidden rounded-[10px] bg-sunken shadow-[0_0_0_0.5px_var(--color-line-strong)] transition-[scale] duration-220 ease-out group-active:scale-[0.97]">
        {account.cover ? <CoverPicture account={account.folder} item={account.cover} size={480} /> : null}
      </span>
      <span className="mt-1.75 truncate font-medium">{account.folder}</span>
      {account.newCount > 0 ? (
        <span className="text-small text-accent">{account.newCount >= 100 ? "100+" : formatCount(account.newCount)} new</span>
      ) : (
        <span className="truncate text-small text-ink-2">{updated ? `Updated ${updated}` : " "}</span>
      )}
    </>
  );
}

/** The accounts updated last, as covers. Choosing one fills the form. */
export function RecentAccounts({
  accounts,
  now,
  onPick,
}: {
  accounts: readonly LibraryAccount[];
  now: number;
  onPick: (account: LibraryAccount) => void;
}) {
  if (accounts.length === 0) return null;
  return (
    <section aria-label="Recent" className="mx-auto mt-4 w-full max-w-190">
      <div className="mb-3 flex items-baseline justify-between">
        <h2 className="m-0 text-title">Recent</h2>
        <Link href="/library" className="text-accent hover:underline">
          Show Library
        </Link>
      </div>
      <div className="grid grid-cols-3 gap-4 sm:grid-cols-5">
        {accounts.slice(0, SHOWN).map((account) =>
          // A link cannot be rebuilt from a folder name, so these open the account instead.
          account.site === "url" ? (
            <Link key={account.folder} href={`/library/${encodeURIComponent(account.folder)}`} className={TILE}>
              <Tile account={account} now={now} />
            </Link>
          ) : (
            <button
              key={account.folder}
              type="button"
              className={TILE}
              onClick={() => {
                onPick(account);
                window.scrollTo({ top: 0 });
              }}
            >
              <Tile account={account} now={now} />
            </button>
          ),
        )}
      </div>
    </section>
  );
}
