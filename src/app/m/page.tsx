import type { PhoneAccountCard } from "@/components/mobile/phone/account-cards";
import { MobileAccountView } from "@/app/m/account-view";
import { FavoritesScreen } from "@/components/mobile/phone/favorites-screen";
import { LibraryScreen } from "@/components/mobile/phone/library-screen";
import type { FavoriteGroup } from "@/lib/gallery";
import { enrichLibraryEntry } from "@/lib/update-spec";
import { getAccountCard, listFavorites } from "@/server/gallery-media";
import { peekAccountMarks } from "@/server/gallery-state";
import { listAccounts } from "@/server/library";
import { listRuns } from "@/server/store";

export const dynamic = "force-dynamic";

async function loadCards(): Promise<PhoneAccountCard[]> {
  const [accounts, runs] = await Promise.all([listAccounts(), listRuns(Number.MAX_SAFE_INTEGER)]);
  return Promise.all(
    accounts.map(async (account) => {
      const site = enrichLibraryEntry(account, runs).site ?? (await peekAccountMarks(account.folder)).site;
      const card = await getAccountCard(account.folder, site, { readOnly: true }).catch((error: unknown) => {
        console.warn(`grabberX: could not read ${account.folder}.`, error);
        return null;
      });
      return {
        folder: account.folder,
        files: card ? card.images + card.videos : 0,
        bytes: card?.bytes ?? 0,
        newCount: card?.newCount ?? 0,
        openedAt: card?.openedAt,
        covers: card?.covers ?? [],
      };
    }),
  );
}

export default async function MobileHomePage({ searchParams }: PageProps<"/m">) {
  const now = Date.now();
  const query = await searchParams;
  // An account named like a phone page (history, settings…) opens here, since /m/<name> is that page.
  if (typeof query.account === "string" && query.account !== "") return <MobileAccountView account={query.account} />;
  // A query, not a /m/favorites page, which would hide an account of that name.
  if (query.view === "favorites") {
    let groups: FavoriteGroup[] = [];
    try {
      groups = await listFavorites({ readOnly: true });
    } catch (error) {
      console.error("grabberX: could not list favorites for the mobile gallery.", error);
    }
    return <FavoritesScreen groups={groups} />;
  }

  let cards: PhoneAccountCard[] = [];
  let failed = false;
  try {
    cards = await loadCards();
  } catch (error) {
    failed = true;
    console.error("grabberX: could not list accounts for the mobile gallery.", error);
  }
  return <LibraryScreen cards={cards} failed={failed} now={now} />;
}
