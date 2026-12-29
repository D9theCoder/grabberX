import { NewFeed } from "@/components/gallery/new-feed";
import { QuickSort } from "@/components/gallery/quick-sort";
import { isGalleryAccount } from "@/server/gallery-input";
import { listAccountPosts, listNewPosts } from "@/server/gallery-media";
import { requireSetup } from "@/server/setup";
import { getSettings } from "@/server/store";

export const dynamic = "force-dynamic";

export default async function NewPage({ searchParams }: PageProps<"/new">) {
  await requireSetup();
  const { view, account } = await searchParams;
  if (view === "sort") {
    const folder = isGalleryAccount(account) ? account : undefined;
    return <QuickSort key={folder ?? ""} account={folder} first={folder === undefined ? await listNewPosts() : await listAccountPosts(folder)} />;
  }
  const [first, settings] = await Promise.all([listNewPosts(), getSettings()]);
  return (
    <main className="flex flex-col gap-5 px-5 pt-6 pb-16 sm:px-7">
      <NewFeed first={first} grouped={settings.groupPosts} now={Date.now()} />
    </main>
  );
}
