import { router } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import type { GridTile } from "@grabberx/shared/gallery/sections";
import { postKeysByAccount } from "../../../core/favorites";
import { counted } from "../../../core/look";
import { mergedKeys, newPostsOf } from "../../../core/new-posts";
import { openAlbumFrom } from "../../../gallery/album-origin";
import { CollectionScreen } from "../../../gallery/collection-screen";
import type { CollectionOrder } from "../../../gallery/collection-screen";
import type { FileActions } from "../../../gallery/use-file-actions";
import { useLibrary } from "../../../state/library-context";
import { seeEverything, seePosts, useNewKeys } from "../../../state/new-posts";
import { StarIcon } from "../../../ui/icons";
import { AllSeenIcon, ByNameIcon, CalendarIcon, SeenIcon } from "../../../ui/menu-icons";
import { Text } from "../../../ui/text";
import { type, useColors } from "../../../ui/theme";

const ORDERS: CollectionOrder[] = [
  { value: "date", label: "Date", hint: "All accounts together", icon: CalendarIcon },
  { value: "name", label: "Account name", icon: ByNameIcon },
];

/** Counts these as seen, and tells the PC. */
const see = (tiles: readonly GridTile[]) => seePosts([...postKeysByAccount(tiles)].map(([account, keys]) => ({ account, keys })));
const seeOne = (tile: GridTile) => see([tile]);

/**
 * What came in and nobody saw yet, from every account. A post is seen once it was opened in the viewer, became a favorite or
 * was marked as seen; scrolling past it says nothing. It stays until the screen is opened again.
 */
export default function NewScreen() {
  const { listing, problem } = useLibrary();
  const colors = useColors();
  const unseen = useNewKeys();
  const held = useRef(unseen);
  held.current = mergedKeys(held.current, unseen);
  const keys = held.current;
  const collection = useMemo(() => (listing && keys ? newPostsOf(listing, keys) : null), [listing, keys]);
  const starred = useMemo(() => new Map(listing?.accounts.map(({ folder, favorites }) => [folder, new Set(favorites)])), [listing]);
  const starredOf = useCallback((account: string) => starred.get(account), [starred]);
  const [busy, setBusy] = useState(false);
  const left = [...(unseen?.values() ?? [])].reduce((sum, own) => sum + own.size, 0);

  async function markAll(actions: FileActions) {
    setBusy(true);
    try {
      const undo = await seeEverything();
      actions.say("Everything is marked as seen.", false, {
        label: "Undo",
        onPress: () => void undo().catch((error: unknown) => actions.say(error instanceof Error ? error.message : "That can't be undone any more.", true)),
      });
    } catch (error) {
      actions.say(error instanceof Error ? error.message : "The posts couldn't be marked as seen.", true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <CollectionScreen
      title="New"
      collection={collection}
      subtitle={left === 0 ? "You have seen everything." : `${counted(left, "new post")} from ${counted(unseen?.size ?? 0, "account")}`}
      orders={ORDERS}
      back={{ label: "Library", onPress: () => (router.canGoBack() ? router.back() : router.replace("/")) }}
      starred={starredOf}
      onOpenAccount={(name) => openAlbumFrom("new", name)}
      onViewed={seeOne}
      gridActions={(actions) => [
        { label: "Mark all seen", icon: (color) => <AllSeenIcon color={color} size={20} />, disabled: busy || left === 0, onPress: () => void markAll(actions) },
      ]}
      action={({ tiles, blocked, actions, done }) => {
        const waiting = tiles.filter(({ account, post }) => unseen?.get(account)?.has(post.key));
        const count = new Set(waiting.map(({ account, post }) => `${account}/${post.key}`)).size;
        return [
          {
            label: "Favorite",
            icon: (color) => <StarIcon color={color} />,
            disabled: tiles.length === 0,
            blocked: blocked.favorite,
            onPress: () => {
              for (const [account, own] of postKeysByAccount(tiles)) void actions.favorite(account, own, true);
              see(tiles);
              done();
            },
          },
          {
            label: "Mark as seen",
            short: "Seen",
            icon: (color) => <SeenIcon color={color} />,
            disabled: count === 0,
            onPress: () => {
              see(waiting);
              actions.say(`Marked ${counted(count, "post")} as seen.`);
              done();
            },
          },
        ];
      }}
      empty={({ filter, query, total }) => (
        <Text style={[type.body, { color: colors.ink2 }]}>
          {!unseen
            ? problem?.kind === "unreachable"
              ? "Your PC says what is new, and it can't be reached right now."
              : "Your PC hasn't said what is new. If this stays, update grabberX on the PC."
            : total === 0
              ? "Nothing new. Posts that your updates bring in show up here until you have seen them."
              : query === ""
                ? `No new ${filter === "videos" ? "videos" : "photos"}.`
                : "No account with new posts has that name."}
        </Text>
      )}
    />
  );
}
