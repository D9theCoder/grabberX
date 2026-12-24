import "server-only";
import { cache } from "react";
import type { AccountCard } from "@grabberx/shared/lib/gallery";
import type { LibraryEntry } from "@grabberx/shared/lib/spec";
import { viewScoreAt } from "@grabberx/shared/lib/view-score";
import { enrichLibraryEntry, folderKey, groupRunsByFolder, holdsOwnFiles, needsAccount } from "@/lib/update-spec";
import { usernameOf } from "@/server/album-names";
import { settleFolderSources } from "@/server/folder-site";
import { getAccountCard } from "@/server/gallery-media";
import { accountSite, getAccountMarks } from "@/server/gallery-state";
import { listAccounts } from "@/server/library";
import { runQueue } from "@/server/run-queue";
import { getSettings, listRuns } from "@/server/store";

export interface LibraryRow {
  entry: LibraryEntry;
  /** Read up front, so "Last opened" is in order before any folder is scanned. */
  openedAt?: number;
  /** The "Most viewed" score, read up front for the same reason. */
  views?: number;
  /** Null when the folder couldn't be read. */
  card: Promise<AccountCard | null>;
}

/** Shared by the sidebar and the page within one request. Folder scans are not awaited here. */
export const loadLibraryRows = cache(async (): Promise<LibraryRow[]> => {
  const [settings, accounts, runs] = await Promise.all([getSettings(), listAccounts(), listRuns(Number.MAX_SAFE_INTEGER)]);
  const activeRuns = runQueue.list();
  const history = groupRunsByFolder(runs);
  const now = Date.now();
  const sources = await settleFolderSources(settings.mediaRoot, accounts.filter((account) => !account.remote).map((account) => account.folder), runs);
  return Promise.all(
    accounts.map(async (account) => {
      const accountRuns = history.get(folderKey(account.folder)) ?? [];
      const from = sources.get(folderKey(account.folder));
      const enriched = enrichLibraryEntry(account, accountRuns, activeRuns, from?.source);
      const site = await accountSite(enriched.folder, enriched.site);
      const sites = from?.sites ?? [];
      const username = usernameOf(from, site);
      const entry: LibraryEntry = {
        ...enriched,
        ...(site ? { site } : {}),
        ...(username !== undefined ? { account: username } : {}),
        ...(sites.length > 1 ? { mixedSites: sites } : {}),
        ...(holdsOwnFiles(from) ? { ownFiles: true } : {}),
        ...(needsAccount(account.folder, accountRuns, from) ? { needsAccount: true } : {}),
      };
      const { openedAt, views } = await getAccountMarks(entry.folder);
      const card = getAccountCard(entry.folder, entry.site).catch((error: unknown) => {
        console.warn(`grabberX: could not read ${entry.folder}.`, error);
        return null;
      });
      return { entry, ...(openedAt === undefined ? {} : { openedAt }), ...(views ? { views: viewScoreAt(views, now) } : {}), card };
    }),
  );
});
