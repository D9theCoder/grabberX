import { useState } from "react";
import type { ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import type { LayoutChangeEvent } from "react-native";
import { STORY_VIEWS } from "@grabberx/shared/lib/gallery";
import type { GalleryFilter, GallerySort, StoryView } from "@grabberx/shared/lib/gallery";
import { SORTS } from "../core/library";
import { TextButton } from "../ui/controls";
import { Segmented } from "../ui/group";
import type { SegmentOption } from "../ui/group";
import { Capsule } from "../ui/header";
import { CheckIcon } from "../ui/icons";
import { useLook } from "../ui/look";
import { IconButton, ripple } from "../ui/material";
import { AllFilesIcon, FavoriteIcon, FilmIcon, NewestIcon, OldestIcon, PhotoIcon } from "../ui/menu-icons";
import { Text } from "../ui/text";
import { materialType, space, useColors, useMaterial } from "../ui/theme";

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
  /** An album with posts and stories shows either alone, or both. */
  stories?: { view: StoryView; onView: (view: StoryView) => void };
  filters: readonly { value: T; label: string }[];
  filter: T;
  onFilter: (filter: T) => void;
  sort: GallerySort;
  onSort: (sort: GallerySort) => void;
}

/** What a grid shows and in which order, on one line under its title, with an album's posts or stories on one above it. It scrolls away with the title. */
export function GridTools<T extends GalleryFilter>({ stories, ...props }: Props<T>) {
  const { material } = useLook();
  return (
    <>
      {stories ? (
        <View style={[styles.inset, styles.stories]}>
          <Segmented<StoryView> label="Posts and stories" value={stories.view} options={STORY_VIEWS} onChange={stories.onView} stretch />
        </View>
      ) : null}
      {material ? <MaterialTools {...props} /> : <SegmentedTools {...props} />}
    </>
  );
}

/** The sort shares the filter's row, so it is drawn as icons; the words are what a screen reader says. */
const SORT_ICONS: SegmentOption<GallerySort>[] = SORTS.map((option) => ({
  ...option,
  spoken: `${option.label} first`,
  icon: (color) => sortIcon(option.value, color),
}));

/**
 * Apple's segmented controls. In Liquid Glass the filter has the lens that slides to the chosen one, and the order is one
 * round button of glass that turns it over.
 */
function SegmentedTools<T extends GalleryFilter>({ filters, filter, onFilter, sort, onSort }: Props<T>) {
  const { glass } = useLook();
  const colors = useColors();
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
        {glass ? (
          <Capsule flat>
            <TextButton accessibilityLabel={`${sortName(sort)} first`} icon={sortIcon(sort, colors.ink)} onPress={() => onSort(other(sort))} />
          </Capsule>
        ) : (
          <Segmented<GallerySort> label="Sort by" value={sort} options={SORT_ICONS} onChange={onSort} dense />
        )}
      </View>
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
  stories: { marginBottom: space.small },
  fill: { flex: 1 },
  chips: { gap: space.small, paddingHorizontal: space.screen, paddingVertical: space.small },
  chip: { height: 32, flexDirection: "row", alignItems: "center", gap: space.small, paddingHorizontal: space.screen, borderWidth: 1, borderRadius: 8, overflow: "hidden" },
});
