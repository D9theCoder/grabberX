import Link from "next/link";
import { updateCheckState } from "@/app/library/actions";
import { loadLibraryRows } from "@/app/library/library-data";
import { AutoSync } from "@/components/auto-sync";
import { BackToLibrary } from "@/components/back-link";
import { AlbumGallery } from "@/components/gallery/album-gallery";
import { DuplicatesView } from "@/components/duplicates-view";
import { StorageView } from "@/components/storage-view";
import { FavoritesGallery } from "@/components/gallery/favorites-gallery";
import { PostSearchView } from "@/components/gallery/post-search-view";
import { LibraryView } from "@/components/library-view";
import { currentDuplicates } from "@/server/duplicates";
import { searchPosts } from "@/server/post-search";
import { storageOverview } from "@/server/storage";
import { listAlbumGroups, listFavorites } from "@/server/gallery-media";
import { albumSummaries } from "@/server/gallery-state";
import { isAlbumId } from "@grabberx/shared/lib/albums";
import { pageVersion } from "@/server/page-version";
import { requireSetup } from "@/server/setup";
import { getSettings } from "@/server/store";

export const dynamic = "force-dynamic";

const PAGE = "flex flex-col gap-5 px-5 pt-6 pb-16 sm:px-7";

export default async function LibraryPage({ searchParams }: PageProps<"/library">) {
  await requireSetup();
  const { view, id, q } = await searchParams;
  // Taken before anything is read, so a change made while reading is picked up by the next check.
  const version = await pageVersion("library");

  if (view === "favorites") {
    return (
      <main className={PAGE}>
        <AutoSync scope="library" version={version} />
        <BackToLibrary className="self-start" />
        <h1 className="m-0 text-display">Favorites</h1>
        <FavoritesGallery groups={await listFavorites()} grouped={(await getSettings()).groupPosts} />
      </main>
    );
  }

  if (view === "duplicates") {
    return (
      <main className={PAGE}>
        <BackToLibrary className="self-start" />
        <DuplicatesView initial={await currentDuplicates()} />
      </main>
    );
  }

  if (view === "search") {
    const text = (Array.isArray(q) ? q[0] : q) ?? "";
    return (
      <main className={PAGE}>
        <BackToLibrary className="self-start" />
        <h1 className="m-0 text-display">Find posts</h1>
        <PostSearchView query={text} result={await searchPosts(text)} grouped={(await getSettings()).groupPosts} />
      </main>
    );
  }

  if (view === "storage") {
    return (
      <main className={PAGE}>
        <AutoSync scope="library" version={version} />
        <BackToLibrary className="self-start" />
        <StorageView overview={await storageOverview()} />
      </main>
    );
  }

  if (view === "album") {
    const found = isAlbumId(id) ? await listAlbumGroups(id) : null;
    return (
      <main className={PAGE}>
        <AutoSync scope="library" version={version} />
        <BackToLibrary className="self-start" />
        {found ? (
          <AlbumGallery
            album={{ id: found.album.id, name: found.album.name, posts: found.album.posts.length }}
            groups={found.groups}
            ids={found.ids}
            grouped={(await getSettings()).groupPosts}
          />
        ) : (
          <p className="m-0 text-body text-ink-2">That album doesn&apos;t exist any more.</p>
        )}
      </main>
    );
  }

  const [rows, albums] = await Promise.all([loadLibraryRows(), albumSummaries()]);

  // An empty library only needs one way forward: the Download page.
  if (rows.length === 0) {
    return (
      <main className={PAGE}>
        <AutoSync scope="library" version={version} />
        <h1 className="m-0 text-display">Library</h1>
        <p className="m-0 text-body text-ink-2">
          No accounts yet. Your first download will show up here.{" "}
          <Link href="/" className="text-link hover:underline">
            Start a download
          </Link>
        </p>
      </main>
    );
  }

  return (
    <main className={PAGE}>
      <AutoSync scope="library" version={version} />
      <LibraryView rows={rows} albums={albums} now={Date.now()} initialCheck={await updateCheckState()} />
    </main>
  );
}
