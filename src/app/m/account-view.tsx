import Link from "next/link";
import { AccountScreen } from "@/components/mobile/phone/account-screen";
import { PhoneTabs, TAB_BAR_SPACE } from "@/components/mobile/phone/tab-bar";
import type { GalleryItem, GalleryMeta } from "@/lib/gallery";
import type { SiteId } from "@/lib/spec";
import { enrichLibraryEntry } from "@/lib/update-spec";
import { knownAccountMeta, listAccountMedia } from "@/server/gallery-media";
import { peekAccountMarks } from "@/server/gallery-state";
import { MediaPathError } from "@/server/media";
import { getSettings, listRuns } from "@/server/store";
import { ZIP_MAX_BYTES, ZIP_MAX_FILES } from "@/server/zip";

// The gateway caps a phone's POST at 1 MB; each file path adds about 50 bytes, so 5,000 of them are about 250 KB.
const PHONE_ZIP_FILES = Math.min(ZIP_MAX_FILES, 5000);

async function loadAccount(account: string) {
  const items: GalleryItem[] = await listAccountMedia(account);
  // Only what the on-disk index already has: no file is opened here and no client /api/media/dims call is needed.
  const [meta, marks, runs, settings]: [
    GalleryMeta,
    Awaited<ReturnType<typeof peekAccountMarks>>,
    Awaited<ReturnType<typeof listRuns>>,
    Awaited<ReturnType<typeof getSettings>>,
  ] = await Promise.all([knownAccountMeta(account, items), peekAccountMarks(account), listRuns(Number.MAX_SAFE_INTEGER), getSettings()]);
  const site: SiteId | undefined = enrichLibraryEntry({ folder: account, layout: "unknown" }, runs).site ?? marks.site;
  const paused = settings.pausedAccounts.some((name) => name.toLowerCase() === account.toLowerCase());
  return { items, meta, marks, site, paused };
}

/** One account's album on the phone, for /m/<account> and, for a folder named like a phone page, /m?account=. */
export async function MobileAccountView({ account }: { account: string }) {
  let data: Awaited<ReturnType<typeof loadAccount>> | null = null;
  let problem = "";
  try {
    data = await loadAccount(account);
  } catch (error) {
    problem = error instanceof MediaPathError ? error.message : "That account couldn't be read.";
    if (!(error instanceof MediaPathError)) console.error("grabberX: could not list an account for the mobile gallery.", error);
  }

  if (!data) {
    return (
      <main className={`${TAB_BAR_SPACE} px-4 pt-[calc(env(safe-area-inset-top)+2rem)]`}>
        <p className="m-0 text-body text-ink-2">
          {problem}{" "}
          <Link href="/m" className="underline decoration-line-strong underline-offset-4 hover:text-ink">
            Back to the library
          </Link>
        </p>
        <PhoneTabs current="library" />
      </main>
    );
  }

  return (
    <AccountScreen
      key={account}
      account={account}
      site={data.site}
      items={data.items}
      durations={data.meta.durations}
      favoriteKeys={data.marks.favorites}
      maxZipFiles={PHONE_ZIP_FILES}
      maxZipBytes={ZIP_MAX_BYTES}
      paused={data.paused}
    />
  );
}
