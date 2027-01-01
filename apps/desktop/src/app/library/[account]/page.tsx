import Link from "next/link";
import { AutoSync } from "@/components/auto-sync";
import { BackToLibrary } from "@/components/back-link";
import { GlassBar } from "@/components/ui/glass";
import { AlbumEnter } from "@/components/gallery/album-transition";
import { OddFolder } from "@/components/library/odd-folder";
import { loadAccountPage } from "@/server/account-page";
import { isOddFolder } from "@/server/library";
import { MediaPathError } from "@/server/media";
import { pageVersion } from "@/server/page-version";
import { requireSetup } from "@/server/setup";
import { ZIP_MAX_BYTES, ZIP_MAX_FILES } from "@/server/zip";
import { AccountView } from "./account-view";

export const dynamic = "force-dynamic";

const NO_ACCOUNT = "That account doesn't exist.";

function first(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

export default async function AccountGalleryPage({ params, searchParams }: PageProps<"/library/[account]">) {
  await requireSetup();
  const { account: rawAccount } = await params;
  const query = await searchParams;
  const account = decodeURIComponent(rawAccount);
  const file = first(query.file);

  let data: Awaited<ReturnType<typeof loadAccountPage>> | null = null;
  let problem = "";
  try {
    data = await loadAccountPage(account);
  } catch (error) {
    problem = error instanceof MediaPathError ? NO_ACCOUNT : "That account couldn't be read.";
    if (!(error instanceof MediaPathError)) console.error("grabberX: could not list a library account.", error);
  }

  const odd = data === null && (await isOddFolder(account));

  return (
    <main>
      {data ? (
        <AccountView
          key={account}
          account={account}
          facts={data.facts}
          files={data.files}
          initialFile={file === "" ? undefined : file}
          maxZipFiles={ZIP_MAX_FILES}
          maxZipBytes={ZIP_MAX_BYTES}
        />
      ) : (
        <>
          <AutoSync scope={`account:${account}`} version={await pageVersion(`account:${account}`)} />
          <AlbumEnter account={account}>
            <div className="flex flex-col gap-3 px-5 pt-2 pb-4 sm:px-7 glass:pt-3.5">
              <nav aria-label="Breadcrumb" className="-mb-1 flex min-h-13 items-center glass:mb-2.5 glass:min-h-10">
                <GlassBar>
                  <BackToLibrary className="h-control glass:h-10" />
                </GlassBar>
              </nav>
              <h1 className="m-0 min-w-0 text-display break-all">{account}</h1>
            </div>
            {odd ? (
              <OddFolder folder={account} />
            ) : (
              <p className="px-5 text-body text-ink-2 sm:px-7">
                {problem}{" "}
                <Link href="/library" className="text-link hover:underline">
                  Back to the library
                </Link>
              </p>
            )}
          </AlbumEnter>
        </>
      )}
    </main>
  );
}
