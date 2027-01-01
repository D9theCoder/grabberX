import { router, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { fetchFoundPosts } from "../../../core/api";
import { postKeysByAccount } from "../../../core/favorites";
import { counted } from "../../../core/look";
import type { Listing } from "../../../core/listing";
import { newPostsOf } from "../../../core/new-posts";
import { postsByDate, postsFound, searchKind } from "../../../core/post-search";
import type { FoundPosts } from "../../../core/post-search";
import { openAlbumFrom } from "../../../gallery/album-origin";
import { CollectionScreen } from "../../../gallery/collection-screen";
import type { CollectionOrder } from "../../../gallery/collection-screen";
import { searchKeptCaptions } from "../../../state/captions";
import { useLibrary } from "../../../state/library-context";
import { usePc } from "../../../state/use-pc";
import { StarIcon } from "../../../ui/icons";
import { ByNameIcon, CalendarIcon } from "../../../ui/menu-icons";
import { Text } from "../../../ui/text";
import { type, useColors } from "../../../ui/theme";
import { Loading } from "../../../ui/loading";

/** How soon to look again while the PC reads captions for the first time. */
const READING_MS = 4000;
const ORDERS: CollectionOrder[] = [
  { value: "date", label: "Date", hint: "All accounts together", icon: CalendarIcon },
  { value: "name", label: "Account name", icon: ByNameIcon },
];

/** Posts of every account with these words in their caption, or made in this time. */
export default function FoundPostsScreen() {
  const { q = "" } = useLocalSearchParams<{ q: string }>();
  const { listing, problem, access } = useLibrary();
  const colors = useColors();
  const words = searchKind(q) === "words";
  const away = problem?.kind === "unreachable";
  const pc = usePc(`search:${q}`, async (session) => (words && !away ? await fetchFoundPosts(session, q) : undefined), (data) => (data?.reading ? READING_MS : null));
  /** What this phone's own copy of the captions says, for when the PC can't. */
  const [here, setHere] = useState<{ q: string; listing: Listing; found: FoundPosts } | null>(null);
  const asksPhone = words && !pc.data && (away || pc.data === null);
  useEffect(() => {
    if (!asksPhone || !listing) return;
    let cancelled = false;
    void searchKeptCaptions(listing, q).then((answer) => {
      if (!cancelled) setHere({ q, listing, found: answer });
    });
    return () => {
      cancelled = true;
    };
  }, [asksPhone, listing, q]);
  const local = asksPhone && here?.q === q ? here.found : undefined;
  const found = pc.data ?? local;
  const keys = useMemo(() => (words ? (found ? postsFound(found) : null) : listing ? postsByDate(listing, q) : null), [words, found, listing, q]);
  const collection = useMemo(() => (listing && keys ? newPostsOf(listing, keys) : null), [listing, keys]);
  const starred = useMemo(() => new Map(listing?.accounts.map(({ folder, favorites }) => [folder, new Set(favorites)])), [listing]);
  const starredOf = useCallback((account: string) => starred.get(account), [starred]);
  const posts = collection?.posts ?? 0;
  const count = found?.cut ? `The newest ${counted(posts, "post")}. Add a word or a date to see others.` : counted(posts, "post");

  const nothing = () => {
    if (words && !found) {
      if (asksPhone) return null;
      if (found === null) return "Update grabberX on the PC to find posts by their caption. Dates, like 2025-03, work without it.";
      return pc.error;
    }
    if (local?.noCaptions) {
      return away
        ? "This phone doesn't have the captions yet. It copies them the next time it reaches your PC. A date, like 2025-03, works without them."
        : "Update grabberX on the PC to find posts by their caption. Dates, like 2025-03, work without it.";
    }
    if (found?.noCaptions) return `No captions are saved yet. New downloads save them. For older posts, press Get captions in Settings → Downloads${access.canChangeSettings ? "" : " → PC settings"}.`;
    return "No post matches.";
  };

  return (
    <CollectionScreen
      title={q}
      collection={collection}
      subtitle={!collection ? "" : found?.reading ? `${count}. The PC is still reading captions…` : count}
      orders={ORDERS}
      back={{ label: "Search", onPress: () => (router.canGoBack() ? router.back() : router.replace("/search")) }}
      starred={starredOf}
      onOpenAccount={(name) => openAlbumFrom("search", name)}
      action={({ tiles, blocked, actions, done }) => ({
        label: "Favorite",
        icon: (color) => <StarIcon color={color} />,
        disabled: tiles.length === 0,
        blocked: blocked.favorite,
        onPress: () => {
          for (const [account, own] of postKeysByAccount(tiles)) void actions.favorite(account, own, true);
          done();
        },
      })}
      empty={({ query, total }) => {
        const text = total > 0 && query !== "" ? "No account with these posts has that name." : total > 0 ? "None of these posts has that kind of file." : nothing();
        return text ? <Text style={[type.body, { color: colors.ink2 }]}>{text}</Text> : <Loading />;
      }}
    />
  );
}
