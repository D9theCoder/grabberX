import { NewFeed } from "@/components/gallery/new-feed";
import { listNewPosts } from "@/server/gallery-media";
import { requestTime } from "@/server/request-time";
import { requireSetup } from "@/server/setup";
import { getSettings } from "@/server/store";

export const dynamic = "force-dynamic";

export default async function NewPage() {
  await requireSetup();
  const [first, settings] = await Promise.all([listNewPosts(), getSettings()]);
  return (
    <main className="flex flex-col gap-5 px-5 pt-6 pb-16 sm:px-7">
      <NewFeed first={first} grouped={settings.groupPosts} now={requestTime()} />
    </main>
  );
}
