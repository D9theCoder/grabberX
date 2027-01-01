/**
 * Liquid Glass only: the month at the top of the grid, in a pill among the toolbar's buttons once that month's own
 * title has scrolled up past them. It keeps its own state, so a new month redraws the pill and nothing else.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { StyleSheet, useWindowDimensions } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { DURATION } from "@grabberx/shared/lib/motion-core";
import { monthAt, shortMonth } from "../core/selection";
import { ConnectionLabel, ConnectionPill, useConnectionLabel } from "../ui/detached";
import { Glass } from "../ui/glass";
import { useLook } from "../ui/look";
import { Text } from "../ui/text";
import { bars, space, type, useColors } from "../ui/theme";
import { MONTH_HEIGHT } from "./tile";
import type { useGrid } from "./use-grid";

/** On a narrower screen a whole month doesn't fit between an album's buttons. */
const WHOLE_MONTH_FROM = 400;
const HEIGHT = 32;
const TWO_LINES = 44;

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

/**
 * `pill` goes in the header; `follow` is for every scroll, after the grid has noted where it is. `quiet` leaves the
 * connection out of it, as the header's own does.
 */
export function useMonthPill(grid: ReturnType<typeof useGrid>, topInset: number, quiet = false) {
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
  return { pill: <MonthPill store={store} quiet={quiet} />, follow };
}

function MonthPill({ store, quiet }: { store: ReturnType<typeof createStore>; quiet?: boolean }) {
  const title = useSyncExternalStore(store.subscribe, store.get);
  const colors = useColors();
  const { width } = useWindowDimensions();
  // This pill has the header's middle to itself, so it says for the header that the PC can't be reached.
  const connection = useConnectionLabel();
  const label = quiet ? null : connection;
  if (title === null) return label ? <ConnectionPill label={label} /> : null;
  return (
    <Animated.View entering={FadeIn.duration(DURATION.dialog)} exiting={FadeOut.duration(DURATION.exit)} pointerEvents={label ? "box-none" : "none"}>
      <Glass radius={(label ? TWO_LINES : HEIGHT) / 2} style={[styles.pill, label && styles.twoLines]}>
        <Text numberOfLines={1} style={[type.label, styles.text, { color: colors.ink }]}>
          {width < WHOLE_MONTH_FROM ? shortMonth(title) : title}
        </Text>
        {label ? <ConnectionLabel label={label} /> : null}
      </Glass>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  pill: { height: HEIGHT, justifyContent: "center", paddingHorizontal: space.medium },
  twoLines: { height: TWO_LINES, alignItems: "center" },
  text: { fontWeight: "600", fontVariant: ["tabular-nums"] },
});
