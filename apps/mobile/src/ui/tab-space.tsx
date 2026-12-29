import { useFocusEffect } from "expo-router";
import { createContext, use, useCallback, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { tabScroll } from "../core/look";
import type { TabScroll } from "../core/look";
import { useBarScroll } from "./bar-title";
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
  /** What `small` is now, for a scroll handler that must not redraw when it changes. */
  isSmall: () => boolean;
}

// Two contexts: screens only ever change the bar, so a bar that shrinks mid-scroll redraws no list.
const StateContext = createContext<TabState>({ hidden: false, small: false });
const ControlContext = createContext<TabControls>({ hide: () => () => {}, setSmall: () => {}, isSmall: () => false });

export function TabVisibility({ children }: { children: ReactNode }) {
  const [hiders, setHiders] = useState(0);
  const [small, setState] = useState(false);
  const latest = useRef(false);
  const setSmall = useCallback((next: boolean) => {
    latest.current = next;
    setState(next);
  }, []);
  const isSmall = useCallback(() => latest.current, []);
  const hide = useCallback(() => {
    setHiders((count) => count + 1);
    return () => setHiders((count) => count - 1);
  }, []);
  const state = useMemo(() => ({ hidden: hiders > 0, small }), [hiders, small]);
  const controls = useMemo(() => ({ hide, setSmall, isSmall }), [hide, setSmall, isSmall]);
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

/** For a screen's main list, so the floating tab bar can make room while it is read, and Material's top bar take the title over. Classic ignores it. */
export function useTabScroll() {
  const { glass, material } = useLook();
  const nameBar = useBarScroll();
  const { setSmall, isSmall } = use(ControlContext);
  const last = useRef<TabScroll>({ y: 0, small: false });
  return useCallback(
    /** `placed`: the screen moved the list itself, which says nothing about where the reader is going. */
    (event: NativeSyntheticEvent<NativeScrollEvent>, placed = false) => {
      if (material) nameBar?.(event.nativeEvent.contentOffset.y);
      if (!glass) return;
      const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
      const y = contentOffset.y;
      const small = isSmall();
      if (placed) {
        last.current = { y, small };
        return;
      }
      // A tap or another screen has moved the bar since this list did, so travel is measured from here.
      const from = last.current.small === small ? last.current : { y, small };
      last.current = tabScroll(from, { y, contentHeight: contentSize.height, layoutHeight: layoutMeasurement.height });
      if (last.current.small !== small) setSmall(last.current.small);
    },
    [glass, material, nameBar, setSmall, isSmall],
  );
}

/** How much of the bottom of a screen the tab bar covers. */
export function useTabSpace(): number {
  const { glass, material } = useLook();
  return useSafeAreaInsets().bottom + (glass ? bars.floatingTabs + space.screen : material ? bars.materialTabs : bars.tabs);
}
