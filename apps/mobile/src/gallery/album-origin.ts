import { router } from "expo-router";
import { useCallback } from "react";
import { openScreen } from "../ui/go";

/**
 * Where an album can be opened from besides the Library. Each of these tabs, and Settings, has an album screen of its own,
 * so an album opens over the screen it was asked for on and goes back to it, and the Library is never passed through.
 */
export const ALBUM_ORIGINS = {
  favorites: { label: "Favorites", path: "/favorites" },
  history: { label: "History", path: "/history" },
  search: { label: "Search", path: "/search" },
  settings: { label: "Settings", path: "/settings" },
  // Over the tabs, as Settings is, so the album lies there too.
  similar: { label: "More like this", path: "/settings" },
  // Over the Library itself, so the album is its own screen.
  new: { label: "New", path: "" },
} as const;

export type AlbumOrigin = keyof typeof ALBUM_ORIGINS;

export const isAlbumOrigin = (value: unknown): value is AlbumOrigin => typeof value === "string" && value in ALBUM_ORIGINS;

/** Opens an album over the screen it was asked for on. */
export function openAlbumFrom(from: AlbumOrigin, name: string) {
  openScreen({ pathname: `${ALBUM_ORIGINS[from].path}/account/[name]`, params: { name, from } });
}

/** What an album opened from `from` needs to find its way: the words on its way back, and the screens over it. */
export function useAlbumRoutes(name: string, from: string | undefined) {
  const origin = isAlbumOrigin(from) ? ALBUM_ORIGINS[from] : null;
  const back = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace(origin?.path || "/");
  }, [origin]);
  const openLimits = useCallback(
    () => openScreen({ pathname: origin ? `${origin.path}/update-limits` : "/update-limits", params: { name } }),
    [origin, name],
  );
  return { label: origin?.label ?? "Library", back, openLimits, inLibrary: !origin?.path };
}
