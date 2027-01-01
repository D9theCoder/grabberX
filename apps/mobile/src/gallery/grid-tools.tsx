import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import type { LayoutChangeEvent, ViewInstance } from "react-native";
import Animated, { withTiming } from "react-native-reanimated";
import { STORY_VIEWS } from "@grabberx/shared/lib/gallery";
import type { GalleryFilter, GallerySort, StoryView } from "@grabberx/shared/lib/gallery";
import { SORTS } from "../core/library";
import { rememberAnchor } from "../ui/anchor";
import { InToolbar, TextButton } from "../ui/controls";
import { GlassOnPage, GlassRow } from "../ui/glass";
import { Segmented, SelectPill } from "../ui/group";
import { Capsule } from "../ui/header";
import { UpDownIcon } from "../ui/icons";
import { useLook } from "../ui/look";
import { FilterChip, IconButton } from "../ui/material";
import { BASE, EXIT } from "../ui/motion";
import { AllFilesIcon, FavoriteIcon, FilmIcon, FilterIcon, NewestIcon, OldestIcon, PhotoIcon } from "../ui/menu-icons";
import { afterClosing, Menu, SheetHeading, SheetRow } from "../ui/overlays";
import { useTabSpace } from "../ui/tab-space";
import { Text } from "../ui/text";
import { bars, SEEN, space, type, useColors, useMaterial } from "../ui/theme";
import { WordChip } from "../ui/word-chip";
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

type ToolsProps<T extends GalleryFilter> = Props<T> & { actions?: readonly GridAction[] };

/**
 * What a grid shows and in which order, on one line under its title. An album with stories has its posts or stories first,
 * as one button with a menu. The line scrolls away with the title; `useGridFilter` stands in for it then.
 */
export function GridTools<T extends GalleryFilter>(props: ToolsProps<T>) {
  const { glass } = useLook();
  return glass ? <GlassTools {...props} /> : <ChipTools {...props} />;
}

const turnOver = ({ sort, onSort }: Pick<Props<GalleryFilter>, "sort" | "onSort">): GridAction => ({
  label: `${sortName(sort)} first`,
  icon: (color) => sortIcon(sort, color),
  onPress: () => onSort(other(sort)),
});

/**
 * The PC's toolbar over an album, in the same glass: the filters as icons under a lens that slides to the chosen one, and a round
 * button that turns the order over. What can be done with all of it has its words where they fit between the two.
 */
function GlassTools<T extends GalleryFilter>({ stories, filters, filter, onFilter, sort, onSort, actions }: ToolsProps<T>) {
  const colors = useColors();
  const [fit, setFit] = useState({ row: 0, show: 0, words: 0 });
  const measure = (key: keyof typeof fit) => (event: LayoutChangeEvent) => {
    const value = Math.ceil(event.nativeEvent.layout.width);
    setFit((current) => (current[key] === value ? current : { ...current, [key]: value }));
  };
  const named = fit.words > 0 && fit.show + fit.words + SEEN + 2 * space.small <= fit.row;
  const button = ({ label, icon, disabled, onPress }: GridAction, word: boolean) => (
    <TextButton key={label} label={word ? label : undefined} accessibilityLabel={label} icon={word ? undefined : icon(disabled ? colors.ink3 : colors.ink)} disabled={disabled} onPress={onPress} />
  );
  return (
    <GlassOnPage ground={colors.paper}>
      <GlassRow>
        <InToolbar value>
          <View style={[styles.row, styles.glassRow]} onLayout={measure("row")}>
            <View style={styles.show} onLayout={measure("show")}>
              {stories ? (
                <View style={styles.shrink}>
                  <StoryPicker {...stories} />
                </View>
              ) : null}
              <Segmented<T> label="Show" value={filter} options={filters.map((option) => ({ ...option, icon: FILTER_ICONS[option.value] }))} onChange={onFilter} dense />
            </View>
            {actions?.length ? (
              <>
                {/* The words are measured out of sight, so that they are used only where they fit. */}
                <View style={styles.names} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" onLayout={measure("words")}>
                  {actions.map(({ label }) => (
                    <Text key={label} numberOfLines={1} style={[type.label, styles.name]}>
                      {label}
                    </Text>
                  ))}
                </View>
                <View style={styles.actions}>
                  {named ? actions.map((action) => <Capsule key={action.label}>{button(action, true)}</Capsule>) : <Capsule>{actions.map((action) => button(action, false))}</Capsule>}
                </View>
              </>
            ) : null}
            <Capsule>{button(turnOver({ sort, onSort }), false)}</Capsule>
          </View>
        </InToolbar>
      </GlassRow>
    </GlassOnPage>
  );
}

/** A word for each filter, which scroll sideways where they don't fit, and icon buttons for the rest. */
function ChipTools<T extends GalleryFilter>({ stories, filters, filter, onFilter, sort, onSort, actions }: ToolsProps<T>) {
  const { material } = useLook();
  const colors = useColors();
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
          <WordChip key={value} label={label} on={value === filter} onPress={() => onFilter(value)} />
        ))}
      </ScrollView>
      <View style={styles.buttons}>
        {[...(actions ?? []), turnOver({ sort, onSort })].map(({ label, icon, disabled, onPress }) =>
          material ? (
            <IconButton key={label} tone="tonal" label={label} icon={icon} disabled={disabled} onPress={onPress} />
          ) : (
            <TextButton key={label} accessibilityLabel={label} icon={icon(disabled ? colors.ink3 : colors.accent)} disabled={disabled} onPress={onPress} />
          ),
        )}
      </View>
    </View>
  );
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

const SMALL = 0.9;
const buttonIn = () => {
  "worklet";
  return { initialValues: { opacity: 0, transform: [{ scale: SMALL }] }, animations: { opacity: withTiming(1, BASE), transform: [{ scale: withTiming(1, BASE) }] } };
};
const buttonOut = () => {
  "worklet";
  return { initialValues: { opacity: 1, transform: [{ scale: 1 }] }, animations: { opacity: withTiming(0, EXIT), transform: [{ scale: withTiming(SMALL, EXIT) }] } };
};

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
      style={glass && styles.asSearch}
    />
  );
  return (
    <>
      <Animated.View entering={buttonIn} exiting={buttonOut} style={[styles.floating, { bottom: tabs + space.medium }]}>
        {glass ? (
          <Capsule height={bars.floatingTabs}>{button}</Capsule>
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

const styles = StyleSheet.create({
  row: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: space.medium, gap: space.small },
  glassRow: { marginHorizontal: space.screen, paddingVertical: space.small },
  show: { flexDirection: "row", alignItems: "center", flexShrink: 1, gap: space.small },
  shrink: { flexShrink: 1 },
  actions: { flexDirection: "row", gap: space.small, marginLeft: "auto" },
  names: { position: "absolute", flexDirection: "row", gap: space.small, opacity: 0 },
  name: { fontWeight: "600", paddingHorizontal: 14 },
  pill: { height: 34, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, borderRadius: 17 },
  floating: { position: "absolute", right: space.screen },
  // The circle of Search, which it stands right above in Liquid Glass.
  asSearch: { width: bars.floatingTabs, height: bars.floatingTabs },
  round: { borderRadius: SEEN / 2, boxShadow: "0 4px 14px rgba(0,0,0,0.18)" },
  fill: { flex: 1 },
  chips: { gap: space.small, paddingHorizontal: space.screen, paddingVertical: space.small },
  buttons: { flexDirection: "row", alignItems: "center", marginRight: space.small },
});
