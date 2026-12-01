import Link from "next/link";
import { loadLibraryRows } from "@/app/library/library-data";
import { FavoritesGallery } from "@/components/gallery/favorites-gallery";
import { LibraryView } from "@/components/library-view";
import { LiveRefresh } from "@/components/live-refresh";
import { listFavorites } from "@/server/gallery-media";
import { runQueue } from "@/server/run-queue";
import { requireSetup } from "@/server/setup";

export const dynamic = "force-dynamic";

const PAGE = "flex flex-col gap-6 px-4 pt-6 pb-16 sm:px-6";

export default async function LibraryPage({ searchParams }: PageProps<"/library">) {
  await requireSetup();
  const { view } = await searchParams;
  const active = runQueue.list().length > 0;

  if (view === "favorites") {
    return (
      <main className={PAGE}>
        <LiveRefresh active={active} />
        <h1 className="m-0 text-display">Favorites</h1>
        <FavoritesGallery groups={await listFavorites()} />
      </main>
    );
  }

  const rows = await loadLibraryRows();

  // An empty library only needs one way forward: the Run page.
  if (rows.length === 0) {
    return (
      <main className={PAGE}>
        <h1 className="m-0 text-display">Library</h1>
        <p className="m-0 text-body text-ink-2">
          No accounts yet. Your first download will show up here.{" "}
          <Link href="/" className="text-ink underline underline-offset-2">
            Start a download
          </Link>
        </p>
      </main>
    );
  }

  return (
    <main className={PAGE}>
      <LiveRefresh active={active} />
      <LibraryView rows={rows} now={Date.now()} />
    </main>
  );
}
