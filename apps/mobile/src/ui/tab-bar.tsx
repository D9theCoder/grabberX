import { LinearGradient } from "expo-linear-gradient";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, useColorScheme, useWindowDimensions, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import type { SharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Glass, GlassRow, useRealGlass } from "./glass";
import { SearchIcon } from "./icons";
import { LENS_HEIGHT as HEIGHT, LENS_INSET as INSET, LENS_ITEM, LensTrack, useLensColors } from "./lens-track";
import { useGlassSettings, useLook } from "./look";
import { MaterialNavBar } from "./material";
import { BASE, FAST, PressScale, SPRING } from "./motion";
import { Text } from "./text";
import { bars, space, useColors } from "./theme";

export interface Tab {
  key: string;
  label: string;
  icon: (color: string) => ReactNode;
  current: boolean;
  /** It opens, and has little to offer now. */
  dim?: boolean;
  onPress: () => void;
}

interface Props {
  tabs: Tab[];
  /** The glass bar has shrunk out of the way of a scroll. */
  small: boolean;
  searching: boolean;
  onExpand: () => void;
  onSearch: () => void;
}

/** It lies over the screens and slides off the bottom while a selection needs the room. */
export function TabBar({ hidden, ...props }: Props & { hidden: boolean }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { glass, material } = useLook();
  const [height, setHeight] = useState(bars.tabs + insets.bottom);
  const away = useSharedValue(hidden ? 1 : 0);
  useEffect(() => {
    away.value = withTiming(hidden ? 1 : 0, BASE);
  }, [hidden, away]);
  const slide = useAnimatedStyle(() => ({ transform: [{ translateY: away.value * (height + 8) }] }));
  // Liquid Glass keeps Search in a circle of its own; the other looks give it the bar's last place.
  const withSearch: Tab[] = [
    ...props.tabs,
    { key: "search", label: "Search", icon: (color) => <SearchIcon color={color} />, current: props.searching, onPress: props.onSearch },
  ];

  return (
    <Animated.View
      style={[styles.dock, slide]}
      pointerEvents={hidden ? "none" : "box-none"}
      accessibilityElementsHidden={hidden}
      importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
      onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
    >
      {glass ? (
        <FloatingTabs {...props} />
      ) : material ? (
        <MaterialNavBar items={withSearch} />
      ) : (
        <View
          accessibilityRole="tablist"
          style={[styles.bar, { backgroundColor: colors.paper, borderTopColor: colors.line, paddingBottom: insets.bottom }]}
        >
          {withSearch.map((tab) => {
            const color = tab.current ? colors.accent : colors.ink2;
            return (
              <PressScale
                key={tab.key}
                accessibilityRole="tab"
                accessibilityLabel={tab.label}
                accessibilityState={{ selected: tab.current }}
                to={0.94}
                dim={0.6}
                onPress={tab.onPress}
                style={styles.tab}
              >
                {tab.icon(color)}
                <Text style={[styles.label, { color }]}>{tab.label}</Text>
              </PressScale>
            );
          })}
        </View>
      )}
    </Animated.View>
  );
}

const SHEEN = ["rgba(255,255,255,0.14)", "rgba(255,255,255,0)"] as const;

/**
 * Liquid Glass: a floating capsule with a lens that slides to the current tab, and Search in a circle of its own. Shrunk,
 * the capsule keeps only the current tab; a tap brings the others back.
 */
function FloatingTabs({ tabs, small, searching, onExpand, onSearch }: Props) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const { solid } = useLook();
  const dark = useColorScheme() === "dark";
  const settings = useGlassSettings();
  const { selected } = useLensColors();

  const current = tabs.findIndex((tab) => tab.current);
  // While searching no tab is current, so the capsule keeps showing the one it came from.
  const [last, setLast] = useState(Math.max(0, current));
  if (current >= 0 && current !== last) setLast(current);
  const shown = current >= 0 ? current : last;

  const shrunk = small && settings.shrinkTabs && !searching;
  const full = window.width - 2 * space.screen - HEIGHT - space.small;
  const slot = (full - 2 * INSET) / Math.max(1, tabs.length);

  const mini = useSharedValue(shrunk ? 1 : 0);
  const at = useSharedValue(shown);
  const lit = useSharedValue(current >= 0 ? 1 : 0);
  useEffect(() => {
    mini.value = withSpring(shrunk ? 1 : 0, SPRING.bar);
  }, [shrunk, mini]);
  useEffect(() => {
    at.value = withSpring(shown, SPRING.bar);
  }, [shown, at]);
  useEffect(() => {
    lit.value = withTiming(current >= 0 ? 1 : 0, FAST);
  }, [current, lit]);

  const capsule = useAnimatedStyle(() => ({ width: full - (full - slot - 2 * INSET) * mini.value }), [full, slot]);
  const strip = useAnimatedStyle(() => ({ transform: [{ translateX: -at.value * slot * mini.value }] }), [slot]);
  // Shrunk, the capsule is the current tab, and a pill inside it would draw a second ring.
  const pill = useAnimatedStyle(() => ({ opacity: lit.value * (1 - mini.value), transform: [{ translateX: at.value * slot }] }), [slot]);

  // With the native glass, the pill is the PC's tab lens: it slides, turns clear on the way, and can be dragged.
  const real = useRealGlass();
  const lensed = real && !shrunk && current >= 0;

  const items = tabs.map((tab, index) => {
    // The chosen tab keeps its colour while the glass is away from it; the lens draws its own copy of what it covers.
    const color = tab.current ? selected : tab.dim ? colors.ink2 : colors.ink;
    const gone = shrunk && index !== shown;
    const Item = real ? Pressable : PressScale;
    return (
      <Slot key={tab.key} width={slot} keep={index === shown} mini={mini}>
        <Item
          accessibilityRole="tab"
          accessibilityLabel={tab.label}
          accessibilityState={{ selected: tab.current }}
          accessibilityElementsHidden={gone}
          importantForAccessibility={gone ? "no-hide-descendants" : "auto"}
          {...(real ? {} : { to: 0.94, dim: 0.6 })}
          disabled={gone}
          onPress={shrunk ? onExpand : tab.onPress}
          style={styles.item}
        >
          <Label tab={tab} color={color} />
        </Item>
      </Slot>
    );
  });

  if (real) {
    return (
      <GlassRow>
        <View style={[styles.floating, { paddingBottom: insets.bottom + space.small }]} pointerEvents="box-none">
          <Animated.View style={[styles.capsule, capsule]}>
            <Glass floating radius={HEIGHT / 2} style={styles.fill}>
              <View style={[styles.window, styles.open]}>
                <Animated.View accessibilityRole="tablist" style={[styles.strip, { width: slot * tabs.length }, strip]}>
                  <LensTrack
                    entries={tabs.map((tab) => ({ key: tab.key, current: tab.current, draw: (color) => <Label tab={tab} color={color} /> }))}
                    slot={slot}
                    itemStyle={styles.item}
                    index={shown}
                    dragging={!shrunk}
                    lit={lensed}
                    onPick={(event) => tabs[event.nativeEvent.index]?.onPress()}
                  >
                    {items}
                  </LensTrack>
                </Animated.View>
              </View>
            </Glass>
          </Animated.View>
          <SearchButton searching={searching} selected={selected} onSearch={onSearch} />
        </View>
      </GlassRow>
    );
  }

  return (
    <View style={[styles.floating, { paddingBottom: insets.bottom + space.small }]} pointerEvents="box-none">
      <Animated.View style={[styles.capsule, capsule]}>
        <Glass control radius={HEIGHT / 2} style={styles.fill}>
          <View style={styles.window}>
            <Animated.View accessibilityRole="tablist" style={[styles.strip, { width: slot * tabs.length }, strip]}>
              <Animated.View style={[styles.pill, { width: slot }, pill]} pointerEvents="none">
                <View style={[styles.well, { backgroundColor: solid ? colors.fill : dark ? "rgba(255,255,255,0.13)" : "rgba(0,0,0,0.07)" }]}>
                  {solid ? null : <LinearGradient colors={SHEEN} style={StyleSheet.absoluteFill} />}
                </View>
              </Animated.View>
              {items}
            </Animated.View>
          </View>
        </Glass>
      </Animated.View>
      <SearchButton searching={searching} selected={selected} onSearch={onSearch} />
    </View>
  );
}

function Label({ tab, color }: { tab: Tab; color: string }) {
  return (
    <>
      {tab.icon(color)}
      <Text numberOfLines={1} style={[styles.label, { color }]}>
        {tab.label}
      </Text>
    </>
  );
}

function SearchButton({ searching, selected, onSearch }: { searching: boolean; selected: string; onSearch: () => void }) {
  const colors = useColors();
  const real = useRealGlass();
  const { pill } = useLensColors();
  const Button = real ? Pressable : PressScale;
  return (
    <Glass control floating radius={HEIGHT / 2} style={styles.search}>
      {/* Floating glass tabs show the chosen one by this translucent shade, and Search is one of them. */}
      {searching ? <View style={[styles.chosen, { backgroundColor: pill }]} pointerEvents="none" /> : null}
      <Button
        accessibilityRole="tab"
        accessibilityLabel="Search"
        accessibilityState={{ selected: searching }}
        {...(real ? {} : { to: 0.9, dim: 0.6 })}
        onPress={onSearch}
        style={styles.fill}
      >
        <View style={styles.middle}>
          <SearchIcon color={searching ? selected : colors.ink} />
        </View>
      </Button>
    </Glass>
  );
}

/** One tab's place in the capsule. All but the current one fade as the capsule shrinks. */
function Slot({ width, keep, mini, children }: { width: number; keep: boolean; mini: SharedValue<number>; children: ReactNode }) {
  const fade = useAnimatedStyle(() => ({ opacity: keep ? 1 : Math.max(0, 1 - mini.value * 1.6) }), [keep]);
  return <Animated.View style={[{ width }, fade]}>{children}</Animated.View>;
}

const styles = StyleSheet.create({
  dock: { position: "absolute", left: 0, right: 0, bottom: 0 },
  bar: { flexDirection: "row", borderTopWidth: StyleSheet.hairlineWidth },
  tab: { flex: 1, minHeight: bars.tabs, alignItems: "center", justifyContent: "center", gap: 2 },
  label: { fontSize: 11, lineHeight: 14, fontWeight: "500" },
  floating: { flexDirection: "row", justifyContent: "space-between", paddingHorizontal: space.screen },
  capsule: { height: HEIGHT },
  fill: { flex: 1 },
  window: { flex: 1, margin: INSET, borderRadius: LENS_ITEM / 2, overflow: "hidden" },
  strip: { flex: 1, flexDirection: "row" },
  pill: { position: "absolute", top: 0, bottom: 0, left: 0 },
  well: { flex: 1, borderRadius: LENS_ITEM / 2, overflow: "hidden" },
  item: { height: LENS_ITEM, alignItems: "center", justifyContent: "center", gap: 2 },
  // The lens swells past the capsule's edge; the tabs that leave as it shrinks fade instead of being cut.
  open: { overflow: "visible" },
  search: { width: HEIGHT, height: HEIGHT },
  chosen: { position: "absolute", top: INSET, right: INSET, bottom: INSET, left: INSET, borderRadius: LENS_ITEM / 2 },
  middle: { flex: 1, alignItems: "center", justifyContent: "center" },
});
