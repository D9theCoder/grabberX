import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { updateCheckState } from "@/app/library/actions";
import { loadLibraryRows } from "@/app/library/library-data";
import { AutoSync } from "@/components/auto-sync";
import { BackToLibrary } from "@/components/back-link";
import { AlbumGallery } from "@/components/gallery/album-gallery";
import { DuplicatesView } from "@/components/duplicates-view";
import { StorageView } from "@/components/storage-view";
import { SimilarView } from "@/components/gallery/similar-view";
import { PostSearchView } from "@/components/gallery/post-search-view";
import { NewFolderHost, NewFolderLink } from "@/components/library/own-files-dialogs";
import { LibraryView } from "@/components/library-view";
import { currentDuplicates } from "@/server/duplicates";
import { MediaPathError } from "@/server/media";
import { similarGroups } from "@/server/similar";
import { searchPosts } from "@/server/post-search";
import { storageOverview } from "@/server/storage";
import { listAlbumGroups } from "@/server/gallery-media";
import { albumSummaries } from "@/server/gallery-state";
import { isAlbumId } from "@grabberx/shared/lib/albums";
import { pageVersion } from "@/server/page-version";
import { requireSetup } from "@/server/setup";
import { getSettings } from "@/server/store";

export const dynamic = "force-dynamic";

const PAGE = "flex flex-col gap-5 px-5 pt-6 pb-16 sm:px-7";

export default async function LibraryPage({ searchParams }: PageProps<"/library">) {
  await requireSetup();
  const { view, id, q, account, path } = await searchParams;
  // Taken before anything is read, so a change made while reading is picked up by the next check.
  const version = await pageVersion("library");

  if (view === "favorites") {
    // Its address up to 1.2.15, which a bookmark may still hold.
    redirect("/favorites");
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

  if (view === "similar") {
    const of = { account: typeof account === "string" ? account : "", path: typeof path === "string" ? path : "" };
    const found = await similarGroups(of.account, of.path).catch((error: unknown) => {
      if (error instanceof MediaPathError) return null;
      throw error;
    });
    if (!found) notFound();
    return (
      <main className={PAGE}>
        <BackToLibrary className="self-start" />
        <SimilarView key={`${of.account}/${of.path}`} {...of} {...found} />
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

  return (
    <main className={PAGE}>
      <AutoSync scope="library" version={version} />
      <NewFolderHost>
        {rows.length > 0 ? (
          <LibraryView rows={rows} albums={albums} now={Date.now()} initialCheck={await updateCheckState()} />
        ) : (
          // An empty library only needs its two ways forward: a download, or files of the user's own.
          <>
            <h1 className="m-0 text-display">Library</h1>
            <div className="text-body text-ink-2">
              No accounts yet. Your first download will show up here.{" "}
              <Link href="/" className="text-link hover:underline">
                Start a download
              </Link>{" "}
              or <NewFolderLink>add your own photos and videos</NewFolderLink>.
            </div>
          </>
        )}
      </NewFolderHost>
    </main>
  );
}
