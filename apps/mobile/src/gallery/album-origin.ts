import { router, usePreventRemove } from "expo-router";
import { useCallback, useRef, useState } from "react";
import type { StackNavigation } from "../ui/apple-stack";
import { leaveWithoutFlight } from "./use-album-flight";

/**
 * Albums live in the Library's stack, so one opened from another tab sits on top of the Library. Going back from it
 * should land where it was opened from, so those places say so when they open it.
 */
export const ALBUM_ORIGINS = {
  favorites: { label: "Favorites", tab: "favorites" },
  history: { label: "History", tab: "history" },
  search: { label: "Search", tab: "search" },
} as const;

export type AlbumOrigin = keyof typeof ALBUM_ORIGINS;

export const isAlbumOrigin = (value: unknown): value is AlbumOrigin => typeof value === "string" && value in ALBUM_ORIGINS;

/** Opens an album from another tab, so that going back from it returns there. */
export function openAlbumFrom(from: AlbumOrigin, name: string) {
  router.push({ pathname: "/account/[name]", params: { name, from } }, { withAnchor: true });
}

/** Only a step back returns to the other tab. Pressing the Library tab again still shows the Library. */
const STEPS_BACK = new Set(["GO_BACK", "POP"]);

/**
 * The way back from an album: to the tab it was opened from, when it was, and otherwise down the Library's stack.
 * The Library is not drawn on the way, and the album does not fly home into a grid that isn't there.
 */
export function useAlbumBack(name: string, from: string | undefined, navigation: StackNavigation) {
  const origin = isAlbumOrigin(from) ? ALBUM_ORIGINS[from] : null;
  const leaving = useRef(false);
  const [guarding, setGuarding] = useState(origin !== null);

  // Set up before the album can be left, so a step back that comes in is answered here.
  const stopGuarding = useRef<() => void>(() => {});
  const toOrigin = useCallback(() => {
    if (!origin || leaving.current) return;
    leaving.current = true;
    setGuarding(false);
    stopGuarding.current();
    leaveWithoutFlight(name);
    // The other tab comes to the front first, so the Library under the album is never shown on the way.
    navigation.getParent()?.navigate(origin.tab);
    navigation.pop();
  }, [origin, name, navigation]);

  stopGuarding.current = usePreventRemove(guarding, ({ data, repeat }) => {
    if (STEPS_BACK.has(data.action.type)) return toOrigin();
    setGuarding(false);
    repeat();
  });

  const back = useCallback(() => {
    if (origin) toOrigin();
    else if (router.canGoBack()) router.back();
    else router.replace("/");
  }, [origin, toOrigin]);

  return { label: origin?.label ?? "Library", back };
}
