import Link from "next/link";
import { updateCheckState } from "@/app/library/actions";
import { loadLibraryRows } from "@/app/library/library-data";
import { AutoSync } from "@/components/auto-sync";
import { FavoritesGallery } from "@/components/gallery/favorites-gallery";
import { BackIcon } from "@/components/icons";
import { LibraryView } from "@/components/library-view";
import { listFavorites } from "@/server/gallery-media";
import { pageVersion } from "@/server/page-version";
import { requireSetup } from "@/server/setup";

export const dynamic = "force-dynamic";

const PAGE = "flex flex-col gap-5 px-5 pt-6 pb-16 sm:px-7";

export default async function LibraryPage({ searchParams }: PageProps<"/library">) {
  await requireSetup();
  const { view } = await searchParams;
  // Taken before anything is read, so a change made while reading is picked up by the next check.
  const version = await pageVersion("library");

  if (view === "favorites") {
    return (
      <main className={PAGE}>
        <AutoSync scope="library" version={version} />
        <Link href="/library" data-capsule data-back className="flex items-center gap-0.5 self-start text-accent hover:underline">
          <BackIcon strokeWidth={2.25} className="size-3.5" />
          <span className="glass:sr-only">Library</span>
        </Link>
        <h1 className="m-0 text-display">Favorites</h1>
        <FavoritesGallery groups={await listFavorites()} />
      </main>
    );
  }

  const rows = await loadLibraryRows();

  // An empty library only needs one way forward: the Download page.
  if (rows.length === 0) {
    return (
      <main className={PAGE}>
        <AutoSync scope="library" version={version} />
        <h1 className="m-0 text-display">Library</h1>
        <p className="m-0 text-body text-ink-2">
          No accounts yet. Your first download will show up here.{" "}
          <Link href="/" className="text-accent hover:underline">
            Start a download
          </Link>
        </p>
      </main>
    );
  }

  return (
    <main className={PAGE}>
      <AutoSync scope="library" version={version} />
      <LibraryView rows={rows} now={Date.now()} initialCheck={await updateCheckState()} />
    </main>
  );
}
