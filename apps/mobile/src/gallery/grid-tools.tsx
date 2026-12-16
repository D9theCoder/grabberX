import { useState } from "react";
import type { ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import type { LayoutChangeEvent } from "react-native";
import type { GalleryFilter, GallerySort } from "@grabberx/shared/lib/gallery";
import { SORTS } from "../core/library";
import { Segmented } from "../ui/group";
import type { SegmentOption } from "../ui/group";
import { CheckIcon } from "../ui/icons";
import { useLook } from "../ui/look";
import { IconButton, ripple } from "../ui/material";
import { AllFilesIcon, FavoriteIcon, FilmIcon, NewestIcon, OldestIcon, PhotoIcon } from "../ui/menu-icons";
import { PressScale } from "../ui/motion";
import { Text } from "../ui/text";
import { materialType, space, TOUCH, type, useColors, useMaterial } from "../ui/theme";

const ICON = 20;
const FILTER_ICONS: Record<GalleryFilter, (color: string) => ReactNode> = {
  all: (color) => <AllFilesIcon color={color} size={ICON} />,
  photos: (color) => <PhotoIcon color={color} size={ICON} />,
  videos: (color) => <FilmIcon color={color} size={ICON} />,
  favorites: (color) => <FavoriteIcon color={color} size={ICON} />,
};
const sortIcon = (sort: GallerySort, color: string) => (sort === "newest" ? <NewestIcon color={color} size={ICON} /> : <OldestIcon color={color} size={ICON} />);
const sortName = (sort: GallerySort) => SORTS.find((option) => option.value === sort)!.label;
const other = (sort: GallerySort): GallerySort => (sort === "newest" ? "oldest" : "newest");

interface Props<T extends GalleryFilter> {
  filters: readonly { value: T; label: string }[];
  filter: T;
  onFilter: (filter: T) => void;
  sort: GallerySort;
  onSort: (sort: GallerySort) => void;
}

/** What a grid shows and in which order, on one line under its title. It scrolls away with the title. */
export function GridTools<T extends GalleryFilter>(props: Props<T>) {
  const { glass, material } = useLook();
  return glass ? <GlassTools {...props} /> : material ? <MaterialTools {...props} /> : <ClassicTools {...props} />;
}

/** The sort shares the filter's row, so it is drawn as icons; the words are what a screen reader says. */
const SORT_ICONS: SegmentOption<GallerySort>[] = SORTS.map((option) => ({
  ...option,
  spoken: `${option.label} first`,
  icon: (color) => sortIcon(option.value, color),
}));

/** Apple's segmented controls. */
function ClassicTools<T extends GalleryFilter>({ filters, filter, onFilter, sort, onSort }: Props<T>) {
  // The filter keeps its words while they fit beside the sort; past that it turns to icons too.
  const [fit, setFit] = useState({ row: 0, words: 0, sort: 0 });
  const measure = (key: keyof typeof fit) => (event: LayoutChangeEvent) => {
    const value = Math.ceil(event.nativeEvent.layout.width);
    setFit((current) => (current[key] === value ? current : { ...current, [key]: value }));
  };
  const icons = fit.row > 0 && fit.words > 0 && fit.words + space.small + fit.sort > fit.row;
  const options: readonly SegmentOption<T>[] = icons ? filters.map((option) => ({ ...option, icon: FILTER_ICONS[option.value] })) : filters;
  return (
    <View style={[styles.row, styles.inset]} onLayout={measure("row")}>
      {/* Measured in words only, so the width they need is still known while icons stand in for them. */}
      <View onLayout={icons ? undefined : measure("words")}>
        <Segmented<T> label="Show" value={filter} options={options} onChange={onFilter} dense={icons} />
      </View>
      <View onLayout={measure("sort")}>
        <Segmented<GallerySort> label="Sort by" value={sort} options={SORT_ICONS} onChange={onSort} dense />
      </View>
    </View>
  );
}

/**
 * Liquid Glass: words on the page itself, the chosen one on a quiet fill, scrolling sideways where they don't fit. Glass is for what floats over the page, and a
 * lens in here would scroll along with the photos it is meant to lie over.
 */
function GlassTools<T extends GalleryFilter>({ filters, filter, onFilter, sort, onSort }: Props<T>) {
  const colors = useColors();
  return (
    <View style={[styles.row, styles.sortAtEnd]}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        accessibilityRole="radiogroup"
        accessibilityLabel="Show"
        style={styles.fill}
        contentContainerStyle={styles.words}
      >
        {filters.map(({ value, label }) => {
          const on = value === filter;
          return (
            <PressScale
              key={value}
              accessibilityRole="radio"
              accessibilityLabel={label}
              accessibilityState={{ checked: on }}
              to={1}
              dim={0.5}
              onPress={() => onFilter(value)}
              style={styles.target}
            >
              <View style={[styles.word, on && { backgroundColor: colors.fill }]}>
                <Text numberOfLines={1} style={[type.label, { color: on ? colors.ink : colors.ink2 }]}>
                  {label}
                </Text>
              </View>
            </PressScale>
          );
        })}
      </ScrollView>
      <PressScale accessibilityRole="button" accessibilityLabel={`${sortName(sort)} first`} to={1} dim={0.5} onPress={() => onSort(other(sort))} style={styles.sort}>
        {sortIcon(sort, colors.ink)}
      </PressScale>
    </View>
  );
}

/** Material: filter chips, which scroll sideways where they don't fit, and an icon button for the order. */
function MaterialTools<T extends GalleryFilter>({ filters, filter, onFilter, sort, onSort }: Props<T>) {
  const m = useMaterial();
  return (
    <View style={styles.row}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        accessibilityRole="radiogroup"
        accessibilityLabel="Show"
        style={styles.fill}
        contentContainerStyle={styles.chips}
      >
        {filters.map(({ value, label }) => {
          const on = value === filter;
          const ink = on ? m.onSecondaryContainer : m.onSurfaceVariant;
          return (
            <Pressable
              key={value}
              accessibilityRole="radio"
              accessibilityLabel={label}
              accessibilityState={{ checked: on }}
              hitSlop={8}
              android_ripple={ripple(ink)}
              onPress={() => onFilter(value)}
              style={[styles.chip, on ? { backgroundColor: m.secondaryContainer, borderColor: m.secondaryContainer, paddingLeft: 8 } : { borderColor: m.outlineVariant }]}
            >
              {on ? <CheckIcon color={ink} size={18} /> : null}
              <Text numberOfLines={1} style={[materialType.labelLarge, { color: ink }]}>
                {label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
      <IconButton label={`${sortName(sort)} first`} icon={(color) => sortIcon(sort, color)} onPress={() => onSort(other(sort))} />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: space.medium, gap: space.small },
  inset: { marginHorizontal: space.screen },
  fill: { flex: 1 },
  // The chosen word's fill starts at the screen's margin, as the title over it does.
  words: { paddingHorizontal: space.screen - 2 },
  sortAtEnd: { paddingRight: space.small },
  target: { height: TOUCH, justifyContent: "center", paddingHorizontal: 2 },
  word: { height: 34, borderRadius: 17, paddingHorizontal: 10, justifyContent: "center" },
  sort: { width: TOUCH, height: TOUCH, alignItems: "center", justifyContent: "center" },
  chips: { gap: space.small, paddingHorizontal: space.screen, paddingVertical: space.small },
  chip: { height: 32, flexDirection: "row", alignItems: "center", gap: space.small, paddingHorizontal: space.screen, borderWidth: 1, borderRadius: 8, overflow: "hidden" },
});
