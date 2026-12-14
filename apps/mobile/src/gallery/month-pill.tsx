/**
 * Liquid Glass only: the month at the top of the grid, in a pill among the toolbar's buttons once that month's own
 * title has scrolled up past them. It keeps its own state, so a new month redraws the pill and nothing else.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { StyleSheet } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { DURATION } from "@grabberx/shared/lib/motion-core";
import { monthAt } from "../core/selection";
import { Glass } from "../ui/glass";
import { useLook } from "../ui/look";
import { Text } from "../ui/text";
import { bars, space, type, useColors } from "../ui/theme";
import { MONTH_HEIGHT } from "./tile";
import type { useGrid } from "./use-grid";

const HEIGHT = 32;

function createStore() {
  let title: string | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => title,
    set(next: string | null) {
      if (next === title) return;
      title = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** `pill` goes in the header; `follow` is for every scroll, after the grid has noted where it is. */
export function useMonthPill(grid: ReturnType<typeof useGrid>, topInset: number) {
  const { glass } = useLook();
  const [store] = useState(createStore);
  const { rows, sticky, tops, scroll } = grid;
  const follow = useCallback(() => {
    if (!glass) return;
    const { offset, header } = scroll.current;
    // A month takes over when the middle of its title reaches the middle of the toolbar.
    const y = offset + topInset - bars.header / 2 - header - MONTH_HEIGHT / 2;
    store.set(header > 0 ? monthAt(rows, sticky, tops, y) : null);
  }, [glass, store, rows, sticky, tops, scroll, topInset]);
  // A new filter or order changes what is at the top without a scroll.
  useEffect(follow, [follow]);
  return { pill: <MonthPill store={store} />, follow };
}

function MonthPill({ store }: { store: ReturnType<typeof createStore> }) {
  const title = useSyncExternalStore(store.subscribe, store.get);
  const colors = useColors();
  if (title === null) return null;
  return (
    <Animated.View entering={FadeIn.duration(DURATION.base)} exiting={FadeOut.duration(DURATION.fast)}>
      <Glass radius={HEIGHT / 2} style={styles.pill}>
        <Text numberOfLines={1} style={[type.label, styles.text, { color: colors.ink }]}>
          {title}
        </Text>
      </Glass>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  pill: { height: HEIGHT, justifyContent: "center", paddingHorizontal: space.medium },
  text: { fontWeight: "600", fontVariant: ["tabular-nums"] },
});
