import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import type { LayoutChangeEvent, ViewInstance } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { STORY_VIEWS } from "@grabberx/shared/lib/gallery";
import type { GalleryFilter, GallerySort, StoryView } from "@grabberx/shared/lib/gallery";
import { DURATION } from "@grabberx/shared/lib/motion-core";
import { SORTS } from "../core/library";
import { rememberAnchor } from "../ui/anchor";
import { InToolbar, TextButton } from "../ui/controls";
import { GlassOnPage, GlassRow } from "../ui/glass";
import { Segmented, SelectPill } from "../ui/group";
import type { SegmentOption } from "../ui/group";
import { Capsule } from "../ui/header";
import { UpDownIcon } from "../ui/icons";
import { useLook } from "../ui/look";
import { Chip, FilterChip, IconButton } from "../ui/material";
import { AllFilesIcon, FavoriteIcon, FilmIcon, FilterIcon, NewestIcon, OldestIcon, PhotoIcon } from "../ui/menu-icons";
import { afterClosing, Menu, SheetHeading, SheetRow } from "../ui/overlays";
import { useTabSpace } from "../ui/tab-space";
import { Text } from "../ui/text";
import { space, TOUCH, type, useColors, useMaterial } from "../ui/theme";
import type { useGrid } from "./use-grid";

const ICON = 20;
const FILTER_ICONS: Record<GalleryFilter, (color: string) => ReactNode> = {
  all: (color) => <AllFilesIcon color={color} size={ICON} />,
  photos: (color) => <PhotoIcon color={color} size={ICON} />,
  videos: (color) => <FilmIcon color={color} size={ICON} />,
  favorites: (color) => <FavoriteIcon color={color} size={ICON} />,
};
const ROW_ICONS = { all: AllFilesIcon, photos: PhotoIcon, videos: FilmIcon, favorites: FavoriteIcon };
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

/** What can be done with all of what the grid shows, at the end of its line. */
export interface GridAction {
  label: string;
  icon: (color: string) => ReactNode;
  disabled?: boolean;
  onPress: () => void;
}

/**
 * What a grid shows and in which order, on one line under its title. An album with stories has its posts or stories first,
 * as one button with a menu, and the rest as icons. It scrolls away with the title; `useGridFilter` stands in for it then.
 */
export function GridTools<T extends GalleryFilter>(props: Props<T> & { actions?: readonly GridAction[] }) {
  const { material } = useLook();
  return material ? <MaterialTools {...props} /> : <SegmentedTools {...props} />;
}

const storyName = (view: StoryView) => STORY_VIEWS.find((option) => option.value === view)!.label;

function StoryRows({ view, onView, choose = (run) => run }: NonNullable<Props<GalleryFilter>["stories"]> & { choose?: (run: () => void) => () => void }) {
  return STORY_VIEWS.map(({ value, label }) => <SheetRow key={value} label={value === "all" ? "Posts and stories" : label} checked={value === view} onPress={choose(() => onView(value))} />);
}

/** Posts, stories, or both: a word that opens the three, in the look's own shape. */
function StoryPicker({ view, onView }: NonNullable<Props<GalleryFilter>["stories"]>) {
  const { glass, material } = useLook();
  const colors = useColors();
  const button = useRef<ViewInstance>(null);
  const [open, setOpen] = useState(false);
  const spoken = `Posts and stories, ${storyName(view)}`;
  const show = () => {
    rememberAnchor(button.current);
    setOpen(true);
  };
  return (
    <>
      {glass ? (
        <SelectPill value={storyName(view)} accessibilityLabel={spoken} onPress={() => setOpen(true)} />
      ) : material ? (
        <FilterChip label={storyName(view)} accessibilityLabel={spoken} on={view !== "all"} onPress={() => setOpen(true)} />
      ) : (
        <Pressable
          ref={button}
          accessibilityRole="button"
          accessibilityLabel={spoken}
          hitSlop={8}
          onPress={show}
          style={[styles.pill, { backgroundColor: colors.fill }]}
        >
          <Text numberOfLines={1} style={[type.label, { color: colors.ink }]}>
            {storyName(view)}
          </Text>
          <UpDownIcon color={colors.ink} size={16} />
        </Pressable>
      )}
      <Menu open={open} onClose={() => setOpen(false)}>
        <StoryRows view={view} onView={onView} choose={afterClosing(() => setOpen(false))} />
      </Menu>
    </>
  );
}

/** The bottom of the tools' line is this far under the screen's top bar when the button takes over. */
const TAKES_OVER = 8;

/**
 * The same choices once their line has scrolled away: one round button above the tab bar, by the thumb, so nothing is added
 * at the top. It keeps its own state, so coming and going redraws no grid. `follow` is for every scroll.
 */
export function useGridFilter<T extends GalleryFilter>(grid: ReturnType<typeof useGrid>, topInset: number, props: Props<T>, away: boolean) {
  const [store] = useState(() => {
    let past = false;
    const listeners = new Set<() => void>();
    return {
      get: () => past,
      set(next: boolean) {
        if (next === past) return;
        past = next;
        for (const listener of listeners) listener();
      },
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    };
  });
  const { scroll, rows } = grid;
  const follow = useCallback(() => {
    const { offset, header } = scroll.current;
    store.set(header > 0 && offset > header - topInset - TAKES_OVER);
  }, [store, scroll, topInset]);
  // Another filter can leave a shorter grid, which is then at its top without a scroll.
  useEffect(follow, [follow, rows]);
  return { follow, button: away ? null : <FilterButton store={store} {...props} /> };
}

function FilterButton<T extends GalleryFilter>({ store, stories, filters, filter, onFilter, sort, onSort }: Props<T> & { store: { get: () => boolean; subscribe: (listener: () => void) => () => void } }) {
  const past = useSyncExternalStore(store.subscribe, store.get);
  const [open, setOpen] = useState(false);
  const { glass, material } = useLook();
  const colors = useColors();
  const m = useMaterial();
  const tabs = useTabSpace();
  if (!past && !open) return null;
  const choose = afterClosing(() => setOpen(false));
  const on = filter !== "all";
  const name = filters.find((option) => option.value === filter)?.label ?? "All";
  const color = material ? m.onPrimaryContainer : on ? colors.accent : colors.ink;
  const button = (
    <TextButton
      menu
      on={on}
      accessibilityLabel={`Filter and sort. ${[stories && storyName(stories.view), name, `${sortName(sort)} first`].filter(Boolean).join(", ")}`}
      icon={on ? FILTER_ICONS[filter](color) : <FilterIcon color={color} size={ICON} />}
      onPress={() => setOpen(true)}
    />
  );
  return (
    <>
      <Animated.View entering={FadeIn.duration(DURATION.base)} exiting={FadeOut.duration(DURATION.fast)} style={[styles.floating, { bottom: tabs + space.medium }]}>
        {glass ? (
          <Capsule>{button}</Capsule>
        ) : (
          <View style={[styles.round, material ? { borderRadius: 24, backgroundColor: m.primaryContainer } : { backgroundColor: colors.paper, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line }]}>{button}</View>
        )}
      </Animated.View>
      <Menu open={open} onClose={() => setOpen(false)}>
        {stories ? <SheetHeading>Posts and stories</SheetHeading> : null}
        {stories ? <StoryRows {...stories} choose={choose} /> : null}
        <SheetHeading>Show</SheetHeading>
        {filters.map(({ value, label }) => (
          <SheetRow key={value} label={label} icon={ROW_ICONS[value]} checked={value === filter} onPress={choose(() => onFilter(value))} />
        ))}
        <SheetHeading>Sort by</SheetHeading>
        {SORTS.map(({ value, label }) => (
          <SheetRow key={value} label={`${label} first`} icon={value === "newest" ? NewestIcon : OldestIcon} checked={value === sort} onPress={choose(() => onSort(value))} />
        ))}
      </Menu>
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
function SegmentedTools<T extends GalleryFilter>({ stories, filters, filter, onFilter, sort, onSort, actions }: Props<T> & { actions?: readonly GridAction[] }) {
  const { glass } = useLook();
  const colors = useColors();
  // The filter keeps its words while they fit beside the sort; past that it turns to icons too.
  const [fit, setFit] = useState({ row: 0, words: 0, filter: 0, sort: 0, named: 0 });
  const measure = (key: keyof typeof fit) => (event: LayoutChangeEvent) => {
    const value = Math.ceil(event.nativeEvent.layout.width);
    setFit((current) => (current[key] === value ? current : { ...current, [key]: value }));
  };
  // Beside Posts and stories the words never fit, and Liquid Glass has icons always.
  const icons = glass || stories !== undefined || (fit.row > 0 && fit.words > 0 && fit.words + space.small + fit.sort + (actions ? actions.length * TOUCH + space.small : 0) > fit.row);
  const named = fit.named > 0 && fit.filter + fit.named + fit.sort + 2 * space.small <= fit.row;
  const options: readonly SegmentOption<T>[] = icons ? filters.map((option) => ({ ...option, icon: FILTER_ICONS[option.value] })) : filters;
  const buttons = actions?.map(({ label, icon, disabled, onPress }) => (
    <TextButton key={label} label={named ? label : undefined} accessibilityLabel={label} icon={named ? undefined : icon(disabled ? colors.ink3 : colors.accent)} disabled={disabled} onPress={onPress} />
  ));
  const line = (
    <View style={[styles.row, styles.inset]} onLayout={measure("row")}>
      <View style={styles.show} onLayout={measure("filter")}>
        {stories ? <View style={styles.shrink}><StoryPicker {...stories} /></View> : null}
        {/* Measured in words only, so the width they need is still known while icons stand in for them. */}
        <View onLayout={icons ? undefined : measure("words")}>
          <Segmented<T> label="Show" value={filter} options={options} onChange={onFilter} dense={icons} />
        </View>
      </View>
      {actions ? (
        // Its words are measured out of sight, so that they are used only where they fit.
        <View style={styles.names} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" onLayout={measure("named")}>
          {actions.map(({ label }) => (
            <Text key={label} numberOfLines={1} style={[type.label, styles.name]}>
              {label}
            </Text>
          ))}
        </View>
      ) : null}
      {buttons ? <View style={styles.actions}>{!glass ? buttons : named ? buttons.map((button) => <Capsule key={button.key}>{button}</Capsule>) : <Capsule>{buttons}</Capsule>}</View> : null}
      <View onLayout={measure("sort")}>
        {glass ? (
          <Capsule>
            <TextButton accessibilityLabel={`${sortName(sort)} first`} icon={sortIcon(sort, colors.ink)} onPress={() => onSort(other(sort))} />
          </Capsule>
        ) : stories ? (
          <TextButton accessibilityLabel={`${sortName(sort)} first`} icon={sortIcon(sort, colors.ink)} onPress={() => onSort(other(sort))} />
        ) : (
          <Segmented<GallerySort> label="Sort by" value={sort} options={SORT_ICONS} onChange={onSort} dense />
        )}
      </View>
    </View>
  );
  if (!glass) return line;
  return (
    <GlassOnPage ground={colors.paper}>
      <GlassRow>
        <InToolbar value>{line}</InToolbar>
      </GlassRow>
    </GlassOnPage>
  );
}

/** Material: filter chips, which scroll sideways where they don't fit, and an icon button for the order. */
function MaterialTools<T extends GalleryFilter>({ stories, filters, filter, onFilter, sort, onSort, actions }: Props<T> & { actions?: readonly GridAction[] }) {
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
        {stories ? <StoryPicker {...stories} /> : null}
        {filters.map(({ value, label }) => (
          <Chip key={value} tick label={label} on={value === filter} onPress={() => onFilter(value)} />
        ))}
      </ScrollView>
      {actions?.map(({ label, icon, disabled, onPress }) => <IconButton key={label} tone="tonal" label={label} icon={icon} disabled={disabled} onPress={onPress} />)}
      <IconButton tone="tonal" style={styles.sort} label={`${sortName(sort)} first`} icon={(color) => sortIcon(sort, color)} onPress={() => onSort(other(sort))} />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: space.medium, gap: space.small },
  inset: { marginHorizontal: space.screen },
  show: { flexDirection: "row", alignItems: "center", flexShrink: 1, gap: space.small },
  shrink: { flexShrink: 1 },
  actions: { flexDirection: "row", gap: space.small, marginLeft: "auto" },
  names: { position: "absolute", flexDirection: "row", gap: space.small, opacity: 0 },
  name: { paddingHorizontal: 18 },
  pill: { height: 40, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, borderRadius: 20 },
  floating: { position: "absolute", right: space.screen },
  round: { borderRadius: TOUCH / 2, boxShadow: "0 4px 14px rgba(0,0,0,0.18)" },
  fill: { flex: 1 },
  chips: { gap: space.small, paddingHorizontal: space.screen, paddingVertical: space.small },
  sort: { marginRight: space.small },
});
