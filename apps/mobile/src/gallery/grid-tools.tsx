import { useState } from "react";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import type { LayoutChangeEvent } from "react-native";
import type { GalleryFilter, GallerySort } from "@grabberx/shared/lib/gallery";
import { SORTS } from "../core/library";
import { Segmented } from "../ui/group";
import type { SegmentOption } from "../ui/group";
import { AllFilesIcon, FavoriteIcon, FilmIcon, NewestIcon, OldestIcon, PhotoIcon } from "../ui/menu-icons";
import { space } from "../ui/theme";

const ICON = 20;
const FILTER_ICONS: Record<GalleryFilter, (color: string) => ReactNode> = {
  all: (color) => <AllFilesIcon color={color} size={ICON} />,
  photos: (color) => <PhotoIcon color={color} size={ICON} />,
  videos: (color) => <FilmIcon color={color} size={ICON} />,
  favorites: (color) => <FavoriteIcon color={color} size={ICON} />,
};
/** The sort shares the filter's row, so it is drawn as icons; the words are what a screen reader says. */
const SORT_ICONS: SegmentOption<GallerySort>[] = SORTS.map((option) => ({
  ...option,
  spoken: `${option.label} first`,
  icon: (color) => (option.value === "newest" ? <NewestIcon color={color} size={ICON} /> : <OldestIcon color={color} size={ICON} />),
}));

/** What a grid shows and in which order, on one line under its title. It scrolls away with the title. */
export function GridTools<T extends GalleryFilter>({
  filters,
  filter,
  onFilter,
  sort,
  onSort,
}: {
  filters: readonly { value: T; label: string }[];
  filter: T;
  onFilter: (filter: T) => void;
  sort: GallerySort;
  onSort: (sort: GallerySort) => void;
}) {
  // The filter keeps its words while they fit beside the sort; past that it turns to icons too.
  const [fit, setFit] = useState({ row: 0, words: 0, sort: 0 });
  const measure = (key: keyof typeof fit) => (event: LayoutChangeEvent) => {
    const value = Math.ceil(event.nativeEvent.layout.width);
    setFit((current) => (current[key] === value ? current : { ...current, [key]: value }));
  };
  const icons = fit.row > 0 && fit.words > 0 && fit.words + space.small + fit.sort > fit.row;
  const options: readonly SegmentOption<T>[] = icons ? filters.map((option) => ({ ...option, icon: FILTER_ICONS[option.value] })) : filters;
  return (
    <View style={styles.row} onLayout={measure("row")}>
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

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginHorizontal: space.screen,
    marginBottom: space.medium,
    gap: space.small,
  },
});
