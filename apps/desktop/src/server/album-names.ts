import "server-only";
import type { NamedAlbum } from "@grabberx/shared/lib/album-name";
import type { Run, SiteId } from "@grabberx/shared/lib/spec";
import type { FolderSource } from "@/lib/folder-source";
import { folderKey } from "@/lib/update-spec";
import { settleFolderSources } from "@/server/folder-site";
import { peekAccountMarks } from "@/server/gallery-state";
import { listAccounts } from "@/server/library";
import { getSettings, listRuns } from "@/server/store";

/** The username a folder's posts are from. A link to a page has none, and one of another site than is shown isn't its. */
export function usernameOf(from: Pick<FolderSource, "source"> | undefined, site: SiteId | undefined): string | undefined {
  const source = from?.source;
  return source !== undefined && source.site !== "url" && source.site === site ? source.account : undefined;
}

/** Every album with its site and username, for a list that needs nothing else of it. */
export async function namedAlbums(runs?: readonly Run[]): Promise<NamedAlbum[]> {
  const [{ mediaRoot }, accounts, all] = await Promise.all([getSettings(), listAccounts(), runs ?? listRuns(Number.MAX_SAFE_INTEGER)]);
  const sources = await settleFolderSources(mediaRoot, accounts.filter((entry) => !entry.remote).map(({ folder }) => folder), all, { save: false });
  return Promise.all(
    accounts.map(async ({ folder, site: ofRuns }) => {
      const from = sources.get(folderKey(folder));
      const marks = await peekAccountMarks(folder);
      const site = from?.source?.site ?? marks.source?.site ?? ofRuns ?? marks.site;
      const account = usernameOf(from ?? marks, site);
      return { folder, ...(site ? { site } : {}), ...(account !== undefined ? { account } : {}) };
    }),
  );
}
