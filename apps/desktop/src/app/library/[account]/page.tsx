import { stat } from "node:fs/promises";
import { join } from "node:path";
import Link from "next/link";
import { BackToLibrary } from "@/components/back-link";
import { AlbumEnter } from "@/components/gallery/album-transition";
import { Gallery } from "@/components/gallery/gallery";
import { AutoSync } from "@/components/auto-sync";
import { formatBytes, formatCount, formatRelative } from "@grabberx/shared/lib/format";
import { siteDef } from "@grabberx/shared/lib/sites";
import { enrichLibraryEntry } from "@/lib/update-spec";
import { knownAccountMeta, listAccountMedia } from "@/server/gallery-media";
import { accountSite, getAccountMarks } from "@/server/gallery-state";
import { MediaPathError, resolveMediaPath } from "@/server/media";
import { pageVersion } from "@/server/page-version";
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
  const localDir = await resolveMediaPath(settings.mediaRoot, account, "")
    .then((resolved) => resolved.full)
    .catch((error: unknown) => {
      if (error instanceof MediaPathError && error.status === 404) return null;
      throw error;
    });
  const [items, marks, runs, archive] = await Promise.all([
    // The page refreshes as a run adds files; the walk decides how often a big account is read again.
    listAccountMedia(account, true),
    getAccountMarks(account),
    listRuns(Number.MAX_SAFE_INTEGER),
    localDir ? stat(join(localDir, "archive.sqlite3")).catch(() => null) : Promise.resolve(null),
  ]);
  const entry = enrichLibraryEntry(
    { folder: account, layout: "unknown", lastRunAt: archive?.mtime.toISOString() },
    runs,
  );
  // Only what the on-disk index already has: no file is opened here, so the page renders at once.
  const meta = await knownAccountMeta(account, items);
  const site = await accountSite(account, entry.site);
  return { items, marks, meta, site, lastRunAt: entry.lastRunAt, hasLocalFolder: localDir !== null, grouped: settings.groupPosts };
}

export default async function AccountGalleryPage({ params, searchParams }: PageProps<"/library/[account]">) {
  await requireSetup();
  const { account: rawAccount } = await params;
  const query = await searchParams;
  const account = decodeURIComponent(rawAccount);
  const file = first(query.file);

  // Taken before the files are read: anything that changes while they load shows up as a newer version.
  const version = await pageVersion(`account:${account}`);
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
      <AutoSync scope={`account:${account}`} version={version} />
      <AlbumEnter account={account}>
        <div className="flex flex-col gap-3 px-5 pt-5 pb-4 sm:px-7">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <nav aria-label="Breadcrumb">
              <BackToLibrary className="h-control glass:h-10" />
            </nav>
            {data ? (
              <HeaderActions
                key={account}
                account={account}
                runStatus={activeRun?.status}
                hasLocalFolder={data.hasLocalFolder}
              />
            ) : null}
          </div>
          <div>
            <h1 className="m-0 min-w-0 text-display break-all">{account}</h1>
            {data ? (
              <p className="m-0 mt-0.5 flex flex-wrap gap-x-3 text-ink-2 tabular-nums">
                <span>
                  {formatCount(data.items.length)} {data.items.length === 1 ? "file" : "files"}, {formatBytes(bytes)}
                </span>
                {data.site ? <span>{siteDef(data.site).label}</span> : null}
                {updated ? <span>Updated {updated}</span> : null}
              </p>
            ) : null}
          </div>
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
            grouped={data.grouped}
          />
        ) : (
          <p className="px-5 text-body text-ink-2 sm:px-7">
            {problem}{" "}
            <Link href="/library" className="text-accent hover:underline">
              Back to the library
            </Link>
          </p>
        )}
      </AlbumEnter>
    </main>
  );
}
