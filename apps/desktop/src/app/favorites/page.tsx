import { AutoSync } from "@/components/auto-sync";
import { FavoritesGallery } from "@/components/gallery/favorites-gallery";
import { listFavorites } from "@/server/gallery-media";
import { pageVersion } from "@/server/page-version";
import { requireSetup } from "@/server/setup";
import { getSettings } from "@/server/store";
import { formatCount } from "@grabberx/shared/lib/format";

export const dynamic = "force-dynamic";

export default async function FavoritesPage() {
  await requireSetup();
  const version = await pageVersion("library");
  const [groups, settings] = await Promise.all([listFavorites(), getSettings()]);
  const files = groups.reduce((sum, group) => sum + group.items.length, 0);
  return (
    <main className="flex flex-col gap-5 px-5 pt-6 pb-16 sm:px-7">
      <AutoSync scope="library" version={version} />
      <div>
        <h1 className="m-0 text-display">Favorites</h1>
        {files > 0 ? (
          <p className="m-0 mt-0.5 text-ink-2 tabular-nums">
            {formatCount(files)} {files === 1 ? "file" : "files"} from {formatCount(groups.length)} {groups.length === 1 ? "account" : "accounts"}
          </p>
        ) : null}
      </div>
      <FavoritesGallery groups={groups} grouped={settings.groupPosts} />
    </main>
  );
}
