import { stat } from "node:fs/promises";
import { join } from "node:path";
import Link from "next/link";
import { AlbumEnter } from "@/components/gallery/album-transition";
import { Breadcrumb } from "@/components/gallery/breadcrumb";
import { Gallery } from "@/components/gallery/gallery";
import { LiveRefresh } from "@/components/live-refresh";
import { formatBytes, formatCount, formatRelative } from "@/lib/format";
import { siteDef } from "@/lib/sites";
import { enrichLibraryEntry } from "@/lib/update-spec";
import { knownAccountMeta, listAccountMedia } from "@/server/gallery-media";
import { accountSite, getAccountMarks } from "@/server/gallery-state";
import { MediaPathError, resolveMediaPath } from "@/server/media";
import { runQueue } from "@/server/run-queue";
import { requireSetup } from "@/server/setup";
import { getSettings, listRuns } from "@/server/store";
import { ZIP_MAX_BYTES, ZIP_MAX_FILES } from "@/server/zip";
import { HeaderActions } from "./header-actions";

export const dynamic = "force-dynamic";

const NO_ACCOUNT = "That account doesn't exist.";

function first(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

async function loadAccount(account: string) {
  const settings = await getSettings();
  const { full } = await resolveMediaPath(settings.mediaRoot, account, "");
  const [items, marks, runs, archive] = await Promise.all([
    // The page refreshes every two seconds during a run; re-reading a big account that often is too much.
    listAccountMedia(account, true),
    getAccountMarks(account),
    listRuns(Number.MAX_SAFE_INTEGER),
    stat(join(full, "archive.sqlite3")).catch(() => null),
  ]);
  const entry = enrichLibraryEntry(
    { folder: account, layout: "unknown", lastRunAt: archive?.mtime.toISOString() },
    runs,
  );
  // Only what the on-disk index already has: no file is opened here, so the page renders at once.
  const meta = await knownAccountMeta(account, items);
  const site = await accountSite(account, entry.site);
  return { items, marks, meta, site, lastRunAt: entry.lastRunAt };
}

export default async function AccountGalleryPage({ params, searchParams }: PageProps<"/library/[account]">) {
  await requireSetup();
  const { account: rawAccount } = await params;
  const query = await searchParams;
  const account = decodeURIComponent(rawAccount);
  const file = first(query.file);

  let data: Awaited<ReturnType<typeof loadAccount>> | null = null;
  let problem = "";
  try {
    data = await loadAccount(account);
  } catch (error) {
    problem = error instanceof MediaPathError ? NO_ACCOUNT : "That account couldn't be read.";
    if (!(error instanceof MediaPathError)) console.error("grabberX: could not list a library account.", error);
  }

  const activeRun = runQueue.findActive(account);
  const now = Date.now();
  const bytes = data?.items.reduce((sum, item) => sum + item.size, 0) ?? 0;
  const updated = data?.lastRunAt ? formatRelative(data.lastRunAt, new Date(now)) : "";

  return (
    <main>
      <LiveRefresh active={activeRun !== undefined} />
      <AlbumEnter account={account}>
        <div className="flex flex-col gap-2 px-4 pt-5 pb-4 sm:px-6">
          <Breadcrumb
            items={[
              { label: "Library", href: "/library" },
              { label: account, href: `/library/${encodeURIComponent(account)}` },
            ]}
          />
          <div className="flex flex-wrap items-start justify-between gap-3">
            <h1 className="m-0 min-w-0 font-mono text-display font-normal break-all">{account}</h1>
            {data ? <HeaderActions key={account} account={account} runStatus={activeRun?.status} /> : null}
          </div>
          {data ? (
            <p className="m-0 flex flex-wrap gap-x-4 text-small text-ink-2 tabular-nums">
              {data.site ? <span>{siteDef(data.site).label}</span> : null}
              <span>
                {formatCount(data.items.length)} {data.items.length === 1 ? "file" : "files"}
              </span>
              <span>{formatBytes(bytes)}</span>
              {updated ? <span>Updated {updated}</span> : null}
            </p>
          ) : null}
        </div>
        {data ? (
          <Gallery
            key={account}
            account={account}
            site={data.site}
            items={data.items}
            meta={data.meta}
            marks={data.marks}
            initialFile={file === "" ? undefined : file}
            maxZipFiles={ZIP_MAX_FILES}
            maxZipBytes={ZIP_MAX_BYTES}
          />
        ) : (
          <p className="px-4 text-body text-ink-2 sm:px-6">
            {problem}{" "}
            <Link href="/library" className="underline decoration-line-strong underline-offset-4 hover:text-ink">
              Back to the library
            </Link>
          </p>
        )}
      </AlbumEnter>
    </main>
  );
}
