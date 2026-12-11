import { useFocusEffect } from "expo-router";
import { createContext, use, useCallback, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { tabScroll } from "../core/look";
import type { TabScroll } from "../core/look";
import { useLook } from "./look";
import { bars, space } from "./theme";

interface TabState {
  hidden: boolean;
  /** The floating bar has shrunk out of the way of a scroll. */
  small: boolean;
}

interface TabControls {
  hide: () => () => void;
  setSmall: (small: boolean) => void;
}

// Two contexts: screens only ever change the bar, so a bar that shrinks mid-scroll redraws no list.
const StateContext = createContext<TabState>({ hidden: false, small: false });
const ControlContext = createContext<TabControls>({ hide: () => () => {}, setSmall: () => {} });

export function TabVisibility({ children }: { children: ReactNode }) {
  const [hiders, setHiders] = useState(0);
  const [small, setSmall] = useState(false);
  const hide = useCallback(() => {
    setHiders((count) => count + 1);
    return () => setHiders((count) => count - 1);
  }, []);
  const state = useMemo(() => ({ hidden: hiders > 0, small }), [hiders, small]);
  const controls = useMemo(() => ({ hide, setSmall }), [hide]);
  return (
    <ControlContext value={controls}>
      <StateContext value={state}>{children}</StateContext>
    </ControlContext>
  );
}

export const useTabsHidden = () => use(StateContext).hidden;

export function useFloatingTabs() {
  const { small } = use(StateContext);
  const { setSmall } = use(ControlContext);
  return { small, expand: () => setSmall(false) };
}

/** Takes the tab bar away while `when` holds on the screen in front. */
export function useHideTabs(when: boolean) {
  const { hide } = use(ControlContext);
  useFocusEffect(useCallback(() => (when ? hide() : undefined), [when, hide]));
}

/** A screen starts with the floating bar at full size. */
export function useFullTabs() {
  const { setSmall } = use(ControlContext);
  useFocusEffect(useCallback(() => setSmall(false), [setSmall]));
}

/** For a screen's main list, so the floating tab bar can make room while it is read. Classic ignores it. */
export function useTabScroll() {
  const { glass } = useLook();
  const { setSmall } = use(ControlContext);
  const last = useRef<TabScroll>({ y: 0, small: false });
  return useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (!glass) return;
      last.current = tabScroll(last.current, event.nativeEvent.contentOffset.y);
      setSmall(last.current.small);
    },
    [glass, setSmall],
  );
}

/** How much of the bottom of a screen the tab bar covers. */
export function useTabSpace(): number {
  const { glass } = useLook();
  return useSafeAreaInsets().bottom + (glass ? bars.floatingTabs + space.screen : bars.tabs);
}
