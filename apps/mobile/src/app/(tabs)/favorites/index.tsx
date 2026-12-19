import { useMemo } from "react";
import { PHONE_PERMISSION_LABEL } from "@grabberx/shared/lib/mobile-actions";
import { favoritesOf, postKeysByAccount } from "../../../core/favorites";
import { counted } from "../../../core/look";
import { openAlbumFrom } from "../../../gallery/album-origin";
import { CollectionScreen } from "../../../gallery/collection-screen";
import type { CollectionOrder } from "../../../gallery/collection-screen";
import { useLibrary } from "../../../state/library-context";
import { UnstarIcon } from "../../../ui/icons";
import { ByNameIcon, CalendarIcon, FavoriteIcon } from "../../../ui/menu-icons";
import { Text } from "../../../ui/text";
import { type, useColors } from "../../../ui/theme";

const ORDERS: CollectionOrder[] = [
  { value: "name", label: "Account name", icon: ByNameIcon },
  { value: "count", label: "Most favorites", icon: FavoriteIcon },
  { value: "month", label: "Month", hint: "All accounts together", icon: CalendarIcon },
];

export default function FavoritesScreen() {
  const { listing, problem, access } = useLibrary();
  const colors = useColors();
  const away = problem?.kind === "unreachable";
  const favorites = useMemo(() => (listing ? favoritesOf(listing) : null), [listing]);
  return (
    <CollectionScreen
      title="Favorites"
      collection={favorites}
      subtitle={favorites ? `${counted(favorites.posts, "post")} from ${counted(favorites.accounts.length, "account")}` : ""}
      orders={ORDERS}
      onOpenAccount={(name) => openAlbumFrom("favorites", name)}
      noteFor={(blocked) =>
        blocked.favorite && !away ? `To remove favorites, turn on "${PHONE_PERMISSION_LABEL.canFavorite}" for this phone on the PC.` : null
      }
      action={({ tiles, blocked, actions, done }) => ({
        label: "Unfavorite",
        icon: (color) => <UnstarIcon color={color} />,
        disabled: tiles.length === 0,
        blocked: blocked.favorite,
        onPress: () => {
          void actions.unfavorite(postKeysByAccount(tiles));
          done();
        },
      })}
      empty={({ filter, query, total }) => (
        <>
          <Text style={[type.body, { color: colors.ink2 }]}>
            {total === 0
              ? "No favorites yet. Press the star on a photo or video to keep it here."
              : query === ""
                ? `No ${filter === "videos" ? "videos" : "photos"} in your favorites.`
                : filter === "all"
                  ? "No account with favorites has that name."
                  : `No favorite ${filter} from an account with that name.`}
          </Text>
          {total === 0 && !access.canFavorite && !away ? (
            <Text style={[type.body, { color: colors.ink2 }]}>
              This phone can&apos;t add them yet. On the PC, open Settings, then Phones, and turn on &quot;{PHONE_PERMISSION_LABEL.canFavorite}&quot;.
            </Text>
          ) : null}
        </>
      )}
    />
  );
}
