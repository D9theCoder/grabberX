/** The Library as a list: the PC's table (`src/components/library-table.tsx`), one account to a row. */
import { albumName, spokenAlbum } from "@grabberx/shared/lib/album-name";
import { SiteTag } from "../ui/site-tag";
import { FlashList } from "@shopify/flash-list";
import { useIsFocused } from "expo-router";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ComponentType, ReactElement } from "react";
import { Pressable, ScrollView, StyleSheet, useColorScheme, View } from "react-native";
import type { NativeScrollEvent, NativeSyntheticEvent, RefreshControlProps, TextStyle, ViewInstance, ViewStyle } from "react-native";
import { HOLD_MS } from "@grabberx/shared/gallery/hold-select";
import { HEALTH_COPY } from "@grabberx/shared/lib/account-health";
import { formatBytes, formatCount, formatRelative } from "@grabberx/shared/lib/format";
import type { Rect } from "@grabberx/shared/lib/motion-core";
import { siteDef } from "@grabberx/shared/lib/sites";
import type { SiteId } from "@grabberx/shared/lib/spec";
import { act, fetchAccountStates } from "../core/api";
import type { AccountState } from "../core/api";
import { isNewAlbum } from "../core/library";
import type { AlbumCard } from "../core/library";
import { counted } from "../core/look";
import { STATUS_WORD, updatedAllMessage, updatedHereMessage, whyNot } from "../core/runs";
import { updateOnPhone } from "../state/phone";
import { useUpdatesHere } from "../state/use-updates-here";
import type { UpdateAnswer } from "../state/phone";
import { withQueuedState } from "../core/pc-queue";
import { useNameShown, useQueue } from "../state/pc-queue";
import { useLibrary } from "../state/library-context";
import { useKeptPc } from "../state/use-pc";
import type { useAct } from "../state/use-pc";
import { rememberAnchor } from "../ui/anchor";
import { tick } from "../ui/menu-finger";
import { NOTICE_SPACE, SelectionBar } from "../ui/bars";
import { Checkbox } from "../ui/checkbox";
import { TextButton } from "../ui/controls";
import { interruptLandings, useAway, windowRect } from "../ui/flight";
import { Glass, GlassOnPage, GlassRow } from "../ui/glass";
import { openScreen } from "../ui/go";
import { SelectPill } from "../ui/group";
import { Capsule, LargeTitle } from "../ui/header";
import { CloseIcon, MoreIcon } from "../ui/icons";
import type { IconProps } from "../ui/icons";
import { useLook } from "../ui/look";
import { cornerStyle, evenly, PIECE_GAP, rowCorners } from "../core/expressive";
import { FilterChip, IconButton } from "../ui/material";
import { SplitButton } from "../ui/split-button";
import { CalendarIcon, FilterIcon, GlobeIcon, ReloadIcon } from "../ui/menu-icons";
import { afterClosing, Menu, SheetHeading, SheetRow } from "../ui/overlays";
import { Portal, useBackLayer } from "../ui/portal";
import { useHideTabs, useTabSpace } from "../ui/tab-space";
import { Text } from "../ui/text";
import { space, TOUCH, type, useColors, useMaterial, useShape, MATERIAL_ROW_CORNER, MATERIAL_ROW_PRESSED } from "../ui/theme";
import { NewBadge } from "./album-card";
import { PausedBadge } from "./paused-badge";
import { useAccountMenu } from "./account-menu";
import { Thumb } from "./thumb";

type StatusFilter = "all" | "needsUpdate" | "upToDate" | "failed" | "paused";

const STATUS_FILTERS: ReadonlyArray<{ value: StatusFilter; label: string }> = [
  { value: "all", label: "Any status" },
  { value: "needsUpdate", label: "Needs update" },
  { value: "upToDate", label: "Up to date" },
  { value: "failed", label: "Failed" },
  { value: "paused", label: "Paused" },
];

const MATCHES: Record<StatusFilter, (state: AccountState) => boolean> = {
  all: () => true,
  needsUpdate: (state) => !state.upToDate && !state.needsAccount,
  upToDate: (state) => state.upToDate,
  failed: (state) => state.lastRunFailed || state.health !== undefined,
  paused: (state) => state.paused,
};

const rowKey = (card: AlbumCard) => card.folder;
const STAY_PUT = { disabled: true };
export const COVER_RADIUS = 6;
const COVER_SIZE = 40;
/** The covers of the rows on screen, for an album on its way back to one. */
export const rowCovers = new Map<string, ViewInstance>();
const EMPTY_STATUS: RowStatus = { text: " ", danger: false, paused: false };

interface RowStatus {
  text: string;
  danger: boolean;
  /** Automatic updates skip it: the row says so with a badge beside the name. */
  paused: boolean;
}

function describeState(state: AccountState, now: Date): RowStatus {
  const ran = state.lastRunAt ? formatRelative(state.lastRunAt, now) : "";
  // "Failed" alone says no more than the row's time does, so it keeps the old wording below.
  const health = state.health && state.health !== "failed" ? HEALTH_COPY[state.health].short : null;
  const said = describeRun(state, ran, health);
  return { ...said, paused: state.paused };
}

function describeRun(state: AccountState, ran: string, health: string | null): { text: string; danger: boolean } {
  if (state.needsAccount) return { text: "Account not set", danger: false };
  if (health) return { text: health, danger: true };
  if (state.lastRunFailed) return { text: ran ? `Failed ${ran}` : "Failed", danger: true };
  if (state.upToDate) return { text: "Up to date", danger: false };
  return { text: ran ? `Last run ${ran}` : "No runs yet", danger: false };
}

/** Shared styles and theme values read once for the list, so recycled rows don't each subscribe or allocate styles. */
interface RowSkin {
  dark: boolean;
  still: boolean;
  row: ViewStyle;
  rowStriped: ViewStyle;
  /** Material: every row is a piece of the list with a gap to the next, and a chosen one has its own shape and colour. */
  piece: ViewStyle | null;
  chosen: ViewStyle;
  /** All the words of a chosen row in Material: the quieter ink and the red can't be read on its container. */
  chosenInk: TextStyle | null;
  cover: ViewStyle;
  ink: TextStyle;
  ink2: TextStyle;
  danger: TextStyle;
  ink3: TextStyle;
  moreIcon: ReactElement;
  chosenMoreIcon: ReactElement;
}

export function AccountList({
  cards,
  summary,
  aside,
  top,
  empty,
  pc,
  onOpen,
  onPressIn,
  onScroll,
  refreshControl,
}: {
  /** In the order chosen. */
  cards: readonly AlbumCard[];
  /** Under the screen's large title, while no filter is on. */
  summary: string | null;
  /** Beside the large title. */
  aside?: ReactElement;
  /** How much of the list's top the floating header covers. */
  top: number;
  /** Shown when the library has nothing to list. */
  empty: ReactElement | null;
  pc: ReturnType<typeof useAct>;
  /** Opens an album as the grid does, its cover flying in from `rect` when the row's cover could be measured. */
  onOpen: (card: AlbumCard, rect: Rect | null, radius: number) => void;
  /** The finger is down on a row: the album may start getting ready. */
  onPressIn: (card: AlbumCard) => void;
  onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  refreshControl: ReactElement<RefreshControlProps>;
}) {
  const { listing, prefs, access } = useLibrary();
  const colors = useColors();
  const m = useMaterial();
  const shape = useShape();
  const dark = useColorScheme() === "dark";
  const { still, glass, material } = useLook();
  const focused = useIsFocused();
  const tabSpace = useTabSpace();
  const queue = useQueue();
  const states = useKeptPc("account-states", fetchAccountStates, () => null);
  const known = useMemo(() => (states.data ? new Map(states.data.map((state) => [state.folder, withQueuedState(state, queue)])) : null), [states.data, queue]);
  const menu = useAccountMenu(pc, { pausedOf: (folder) => known?.get(folder)?.paused, mixedOf: (folder) => known?.get(folder)?.mixedSites, needsAccountOf: (folder) => known?.get(folder)?.needsAccount === true, onChanged: () => void states.reload() });
  const { runs, reloadRuns } = menu;
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [siteFilter, setSiteFilter] = useState<SiteId | "all">("all");
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  // What a menu shows stays while it closes; only `open` changes.
  const [picking, setPicking] = useState<{ what: "status" | "site"; open: boolean } | null>(null);

  // A run starting or ending changes what the PC says about its account.
  const working = [...runs].map(([folder, status]) => `${folder}:${status}`).join();
  const last = useRef(working);
  const { reload: reloadStates } = states;
  useEffect(() => {
    if (last.current === working) return;
    last.current = working;
    void reloadStates();
  }, [working, reloadStates]);

  const skin = useMemo<RowSkin>(
    () => ({
      dark,
      still,
      row: { borderRadius: shape.segment },
      rowStriped: { borderRadius: shape.segment, backgroundColor: colors.sunken },
      piece: material ? { backgroundColor: colors.sunken, marginTop: PIECE_GAP } : null,
      chosen: { backgroundColor: colors.segment, ...cornerStyle(evenly(MATERIAL_ROW_PRESSED)) },
      chosenInk: material ? { color: m.onSecondaryContainer } : null,
      cover: { backgroundColor: colors.fill },
      ink: { color: colors.ink },
      ink2: { color: colors.ink2 },
      danger: { color: colors.danger },
      ink3: { color: colors.ink3 },
      moreIcon: <MoreIcon color={material ? colors.ink2 : colors.accent} />,
      chosenMoreIcon: <MoreIcon color={material ? m.onSecondaryContainer : colors.accent} />,
    }),
    [dark, still, material, shape.segment, colors, m],
  );

  // `known` is null from a PC that can't say, undefined until it has answered. Either way no status is shown.
  const sites = useMemo(() => new Map(listing?.accounts.map((account) => [account.folder, account.site])), [listing]);
  const present = useMemo(() => [...new Set(cards.flatMap((card) => sites.get(card.folder) ?? []))], [cards, sites]);
  const visible = useMemo(
    () =>
      cards.filter((card) => {
        if (siteFilter !== "all" && sites.get(card.folder) !== siteFilter) return false;
        if (statusFilter === "all" || !known) return true;
        const state = known.get(card.folder);
        return state !== undefined && MATCHES[statusFilter](state);
      }),
    [cards, sites, siteFilter, statusFilter, known],
  );
  const chosen = useMemo(() => cards.filter((card) => selected.has(card.folder)).map((card) => card.folder), [cards, selected]);
  const allSelected = visible.length > 0 && visible.every((card) => selected.has(card.folder));
  const statusLabel = STATUS_FILTERS.find((filter) => filter.value === statusFilter)!.label;

  const here = useUpdatesHere();
  const updateBlocked = here ? null : whyNot(pc.away, access, "canDownload");

  async function update(folders: string[] | undefined, done?: () => void) {
    if (updateBlocked) {
      pc.say(updateBlocked, true);
      return;
    }
    const answer = await pc.perform<UpdateAnswer>(
      "update",
      (session) =>
        here ? updateOnPhone(folders) : act(session, folders ? { action: "accounts.update", accounts: folders } : { action: "accounts.update" }),
      (result) => (here ? updatedHereMessage : updatedAllMessage)(result.started, result.skipped),
    );
    if (answer) done?.();
    void reloadRuns();
  }

  function toggle(folder: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(folder)) next.add(folder);
      return next;
    });
  }

  function toggleAll() {
    setSelected((current) => {
      const next = new Set(current);
      for (const card of visible) {
        if (allSelected) next.delete(card.folder);
        else next.add(card.folder);
      }
      return next;
    });
  }

  async function openRow(card: AlbumCard, cover: ViewInstance | null) {
    onOpen(card, card.cover ? await windowRect(cover) : null, COVER_RADIUS);
  }
  const now = useMemo(() => new Date(states.at || Date.now()), [states.at]);

  // Formatted once per library/state change so scrolling rows never call Intl number formatting or Date.parse.
  const showSite = present.length > 1;
  const metaByFolder = useMemo(() => {
    const map = new Map<string, string>();
    for (const card of cards) {
      map.set(card.folder, `${counted(card.files, "file")}, ${formatBytes(card.bytes)}`);
    }
    return map;
  }, [cards]);

  // Accounts with files that came in since they were last opened.
  const fresh = useMemo(() => new Set(cards.filter((card) => isNewAlbum(card, prefs.seen)).map((card) => card.folder)), [cards, prefs.seen]);

  const statusByFolder = useMemo(() => {
    if (!known) return null;
    const map = new Map<string, RowStatus>();
    for (const [folder, state] of known) map.set(folder, describeState(state, now));
    return map;
  }, [known, now]);

  // The rows call these through one object that never changes, so a row only draws again when what it shows changes.
  const latest = useRef({
    toggle,
    toggleAll,
    update,
    openRow,
    onPressIn,
    more: menu.show,
  });
  latest.current = {
    toggle,
    toggleAll,
    update,
    openRow,
    onPressIn,
    more: menu.show,
  };
  const rowActions = useMemo<RowActions>(
    () => ({
      toggle: (folder) => latest.current.toggle(folder),
      open: (card, cover) => void latest.current.openRow(card, cover),
      ready: (card) => latest.current.onPressIn(card),
      more: (folder) => latest.current.more(folder),
    }),
    [],
  );

  const busy = pc.busy !== null;
  const extraData = useMemo(
    () => ({ runs, statusByFolder, metaByFolder, fresh, selected, skin }),
    [runs, statusByFolder, metaByFolder, fresh, selected, skin],
  );

  const renderRow = useCallback(
    ({ item: card, index }: { item: AlbumCard; index: number }) => {
      const running = runs.get(card.folder);
      const known = statusByFolder?.get(card.folder) ?? EMPTY_STATUS;
      // A run says how it goes; the badge still says Paused, as one asked for by hand runs all the same.
      const status = running ? { text: STATUS_WORD[running], danger: false, paused: known.paused } : known;
      return (
        <AccountRow
          card={card}
          striped={index % 2 === 0}
          first={index === 0}
          last={index === visible.length - 1}
          meta={metaByFolder.get(card.folder) ?? ""}
          fresh={fresh.has(card.folder)}
          status={status.text}
          failed={status.danger}
          paused={status.paused}
          selected={selected.has(card.folder)}
          skin={skin}
          actions={rowActions}
        />
      );
    },
    [runs, statusByFolder, metaByFolder, fresh, selected, skin, rowActions, visible.length],
  );

  const contentStyle = useMemo(() => ({ paddingHorizontal: space.small, paddingBottom: tabSpace + NOTICE_SPACE }), [tabSpace]);

  const status = statusFilter !== "all";
  const site = siteFilter !== "all";
  const statusSpoken = known ? `Status: ${statusLabel}` : "Status, once your PC answers";
  const siteLabel = site ? siteDef(siteFilter).label : "All sites";
  const filters = [status && statusLabel, site && siteLabel].filter(Boolean).join(", ");
  const subtitle = filters ? `${formatCount(visible.length)} of ${counted(cards.length, "account")}: ${filters}` : summary;
  const choosing = chosen.length > 0;

  const header = useMemo(() => {
    const pickFrom = (what: "status" | "site") => () => setPicking({ what, open: true });
    const heading = <LargeTitle title="Library" subtitle={subtitle} inset={false} aside={aside} />;
    if (cards.length === 0) return <View style={[styles.title, { paddingTop: top }]}>{heading}</View>;
    return (
      <View style={[styles.header, { paddingTop: top }]}>
        <View style={styles.title}>{heading}</View>
        {material ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chips} contentContainerStyle={styles.chipRow}>
            <FilterChip label={status ? statusLabel : "Status"} accessibilityLabel={statusSpoken} on={status} disabled={!known} onPress={pickFrom("status")} />
            {showSite ? <FilterChip label={site ? siteLabel : "Site"} accessibilityLabel={`Site: ${siteLabel}`} on={site} onPress={pickFrom("site")} /> : null}
          </ScrollView>
        ) : glass ? (
          <GlassOnPage ground={colors.paper}>
            <GlassRow>
              <View style={styles.pickers}>
                <SelectPill value={statusLabel} accessibilityLabel={statusSpoken} disabled={!known} onPress={pickFrom("status")} />
                {showSite ? <SelectPill value={siteLabel} accessibilityLabel={`Site: ${siteLabel}`} onPress={pickFrom("site")} /> : null}
              </View>
            </GlassRow>
          </GlassOnPage>
        ) : (
          <View style={styles.tools}>
            <Tool menu icon={FilterIcon} label={statusLabel} on={status} accessibilityLabel={statusSpoken} disabled={!known} onPress={pickFrom("status")} />
            {showSite ? <Tool menu icon={GlobeIcon} label={siteLabel} on={site} accessibilityLabel={`Site: ${siteLabel}`} onPress={pickFrom("site")} /> : null}
          </View>
        )}
        {visible.length > 0 ? (
          <View style={[styles.heading, { borderBottomColor: colors.line }, !glass && !material && styles.ruled]}>
            <Checkbox label="Select all visible accounts" checked={allSelected} onChange={() => latest.current.toggleAll()} dark={dark} still={still} />
            <Text numberOfLines={1} style={[type.small, styles.fill, { color: colors.ink2 }]}>
              Select all
            </Text>
            {/* What to do with the chosen ones is in the bar at the bottom; updating every account is on the Updates screen. */}
          </View>
        ) : null}
      </View>
    );
  }, [subtitle, aside, top, cards.length, status, statusLabel, statusSpoken, known, showSite, site, siteLabel, visible.length, allSelected, glass, material, colors, dark, still]);

  const closePicker = () => setPicking((current) => current && { ...current, open: false });
  const pick = afterClosing(closePicker);

  return (
    <>
      <FlashList
        data={visible}
        keyExtractor={rowKey}
        renderItem={renderRow}
        extraData={extraData}
        maintainVisibleContentPosition={STAY_PUT}
        onTouchStart={interruptLandings}
        onScrollBeginDrag={interruptLandings}
        onScroll={onScroll}
        scrollEventThrottle={16}
        refreshControl={refreshControl}
        contentContainerStyle={contentStyle}
        ListHeaderComponent={header}
        ListEmptyComponent={cards.length > 0 ? <Text style={[type.body, styles.none, { color: colors.ink2 }]}>No accounts match these filters.</Text> : empty}
      />

      {focused && choosing ? (
        <ChosenBar
          count={chosen.length}
          busy={busy}
          onUpdate={() => void update(chosen, () => setSelected(new Set()))}
          onLimits={() => {
            if (updateBlocked) return pc.say(updateBlocked, true);
            openScreen({ pathname: "/update-limits", params: { name: chosen.join(",") } });
            setSelected(new Set());
          }}
          onClear={() => setSelected(new Set())}
        />
      ) : null}

      <Menu open={picking?.open ?? false} onClose={closePicker}>
        {picking?.what === "status" ? (
          <>
            <SheetHeading>Status</SheetHeading>
            {STATUS_FILTERS.map(({ value, label }) => (
              <SheetRow key={value} label={label} checked={statusFilter === value} onPress={pick(() => setStatusFilter(value))} />
            ))}
          </>
        ) : picking?.what === "site" ? (
          <>
            <SheetHeading>Site</SheetHeading>
            <SheetRow label="All sites" checked={siteFilter === "all"} onPress={pick(() => setSiteFilter("all"))} />
            {present.map((site) => (
              <SheetRow key={site} label={siteDef(site).label} checked={siteFilter === site} onPress={pick(() => setSiteFilter(site))} />
            ))}
          </>
        ) : null}
      </Menu>

      {menu.sheets}
    </>
  );
}

/** One of Classic's own tools for the list: an icon and what it is set to, in the accent. */
function Tool({
  icon: Icon,
  disabled,
  ...button
}: {
  icon: ComponentType<IconProps>;
  label: string;
  accessibilityLabel: string;
  menu?: boolean;
  on?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  return <TextButton {...button} disabled={disabled} icon={<Icon color={disabled ? colors.ink3 : colors.accent} size={22} />} />;
}

const NO_LAYOUT = () => {};

/**
 * What to do with the chosen accounts, in the tab bar's place: the way out, how many, their update settings and the update. Liquid Glass
 * floats the three over the list, Classic lays them on a toolbar, and Material on its floating toolbar, the update a split button with the settings in its menu.
 */
function ChosenBar({ count, busy, onUpdate, onLimits, onClear }: { count: number; busy: boolean; onUpdate: () => void; onLimits: () => void; onClear: () => void }) {
  const colors = useColors();
  const { glass, material } = useLook();
  useHideTabs(true);
  useBackLayer(true, onClear);
  const selected = `${formatCount(count)} selected`;
  const label = `Update ${formatCount(count)}`;
  const spoken = `Update ${counted(count, "selected account")}`;
  const words = (
    <Text accessibilityLiveRegion="polite" numberOfLines={1} style={[type.label, styles.count, { color: colors.ink }]}>
      {selected}
    </Text>
  );
  return (
    <Portal>
      <SelectionBar note={null} onLayout={NO_LAYOUT}>
        {material ? (
          <View style={styles.chosen}>
            <IconButton label="Clear selection" icon={(color) => <CloseIcon color={color} />} onPress={onClear} />
            <View style={styles.fill}>{words}</View>
            <SplitButton
              label={label}
              accessibilityLabel={spoken}
              disabled={busy}
              onPress={onUpdate}
              menuLabel="More ways to update"
              menu={(choose) => <SheetRow label="Update settings…" icon={CalendarIcon} onPress={choose(onLimits)} />}
            />
          </View>
        ) : glass ? (
          <GlassRow>
            <View style={[styles.chosen, styles.between]} pointerEvents="box-none">
              <Capsule>
                <TextButton accessibilityLabel="Clear selection" icon={<CloseIcon color={colors.ink} />} onPress={onClear} />
              </Capsule>
              <Glass radius={TOUCH / 2} style={styles.countGlass}>
                {words}
              </Glass>
              <Capsule>
                <TextButton accessibilityLabel="Update settings" icon={<CalendarIcon color={colors.ink} />} disabled={busy} onPress={onLimits} />
                <TextButton label={label} accessibilityLabel={spoken} icon={<ReloadIcon color={colors.ink} />} disabled={busy} onPress={onUpdate} />
              </Capsule>
            </View>
          </GlassRow>
        ) : (
          <View style={[styles.chosen, styles.between]}>
            <TextButton label="Clear" accessibilityLabel="Clear selection" onPress={onClear} />
            {words}
            <View style={styles.chosenActions}>
              <TextButton accessibilityLabel="Update settings" icon={<CalendarIcon color={busy ? colors.ink3 : colors.accent} />} disabled={busy} onPress={onLimits} />
              <TextButton label={label} accessibilityLabel={spoken} disabled={busy} onPress={onUpdate} />
            </View>
          </View>
        )}
      </SelectionBar>
    </Portal>
  );
}

interface RowActions {
  toggle: (folder: string) => void;
  open: (card: AlbumCard, cover: ViewInstance | null) => void;
  ready: (card: AlbumCard) => void;
  more: (folder: string) => void;
}

// Worked out once: a list scrolls through hundreds of these.
const PIECES = {
  only: cornerStyle(rowCorners(0, 1, 24, MATERIAL_ROW_CORNER)),
  first: cornerStyle(rowCorners(0, 3, 24, MATERIAL_ROW_CORNER)),
  middle: cornerStyle(rowCorners(1, 3, 24, MATERIAL_ROW_CORNER)),
  last: cornerStyle(rowCorners(2, 3, 24, MATERIAL_ROW_CORNER)),
};

const accountStyle = ({ pressed }: { pressed: boolean }) => (pressed ? styles.accountPressed : styles.account);
const moreStyle = ({ pressed }: { pressed: boolean }) => (pressed ? styles.morePressed : styles.more);

/** One account, as a row of the PC's table. Uses plain pressables so scrolling rows hold no Reanimated or gesture work. */
const AccountRow = memo(function AccountRow({
  card,
  striped,
  first,
  last,
  meta,
  fresh,
  status,
  failed,
  paused,
  selected,
  skin,
  actions,
}: {
  card: AlbumCard;
  striped: boolean;
  first: boolean;
  last: boolean;
  meta: string;
  /** Files came in since it was last opened. */
  fresh: boolean;
  status: string;
  failed: boolean;
  paused: boolean;
  selected: boolean;
  skin: RowSkin;
  actions: RowActions;
}) {
  const cover = useRef<ViewInstance>(null);
  const more = useRef<ViewInstance>(null);
  const row = useRef<ViewInstance>(null);
  // Hidden while its copy flies into the album, as a grid card's cover is.
  const away = useAway(card.cover?.id ?? "");
  const { folder } = card;
  const name = useNameShown(folder);
  const chosenInk = selected ? skin.chosenInk : null;
  useEffect(() => {
    const view = cover.current;
    if (!view) return;
    rowCovers.set(folder, view);
    return () => {
      // The list reuses rows, so another one may have taken this folder over by now.
      if (rowCovers.get(folder) === view) rowCovers.delete(folder);
    };
  }, [folder]);
  return (
    <View ref={row} collapsable={false} style={[styles.row, skin.piece ? [styles.pieceRow, skin.piece, selected ? skin.chosen : PIECES[first ? (last ? "only" : "first") : last ? "last" : "middle"]] : striped ? skin.rowStriped : skin.row]}>
      <Checkbox subject={folder} label={`Select ${folder}`} checked={selected} onChange={() => actions.toggle(folder)} dark={skin.dark} still={skin.still} />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${spokenAlbum(card)}, ${meta}${fresh ? ", new files" : ""}${paused ? ", paused" : ""}, ${status}`}
        accessibilityHint="Touch and hold for more actions"
        onPressIn={() => actions.ready(card)}
        onPress={() => actions.open(card, cover.current)}
        // The same menu as the row's More button and the PC's right click, opening from the row that was held.
        onLongPress={() => {
          tick();
          rememberAnchor(row.current);
          actions.more(folder);
        }}
        delayLongPress={HOLD_MS}
        style={accountStyle}
      >
        <View ref={cover} collapsable={false} style={[styles.cover, skin.cover, away && styles.away]}>
          {card.cover ? <Thumb file={card.cover} /> : null}
        </View>
        <View style={styles.names}>
          <View style={styles.nameLine}>
            <Text numberOfLines={1} style={[type.label, styles.name, skin.ink, chosenInk]}>
              {name === folder ? albumName(card) : name}
            </Text>
            <SiteTag album={card} />
            {paused ? <PausedBadge /> : null}
            {fresh ? <NewBadge /> : null}
          </View>
          <Text numberOfLines={1} style={[type.small, styles.numbers, skin.ink2, chosenInk]}>
            {meta}
          </Text>
          <Text numberOfLines={1} style={[type.small, failed ? skin.danger : skin.ink2, chosenInk]}>
            {status}
          </Text>
        </View>
      </Pressable>
      <Pressable
        ref={more}
        accessibilityRole="button"
        accessibilityLabel={`More actions for ${folder}`}
        onPress={() => {
          rememberAnchor(more.current);
          actions.more(folder);
        }}
        style={moreStyle}
      >
        {selected ? skin.chosenMoreIcon : skin.moreIcon}
      </Pressable>
    </View>
  );
});

const styles = StyleSheet.create({
  header: { gap: space.tight, paddingBottom: space.tight },
  title: { flexDirection: "row", alignItems: "center", gap: space.small, paddingHorizontal: space.small },
  tools: { flexDirection: "row", alignItems: "center" },
  pickers: { flexDirection: "row", alignItems: "center", gap: space.small, paddingHorizontal: space.small },
  // To the screen's edges, so a chip scrolls off it and not under a margin.
  chips: { marginHorizontal: -space.small },
  chipRow: { gap: space.small, paddingHorizontal: space.screen, paddingVertical: space.small },
  fill: { flex: 1 },
  // As tall as Material's icon button, so nothing moves as it goes while accounts are chosen.
  heading: { minHeight: TOUCH + 4, flexDirection: "row", alignItems: "center", gap: space.tight, paddingHorizontal: space.tight },
  ruled: { borderBottomWidth: StyleSheet.hairlineWidth },
  chosen: { minHeight: TOUCH, flexDirection: "row", alignItems: "center", gap: space.small, paddingHorizontal: space.small },
  chosenActions: { flexDirection: "row", alignItems: "center" },
  between: { justifyContent: "space-between" },
  count: { fontWeight: "600", fontVariant: ["tabular-nums"] },
  countGlass: { height: TOUCH, justifyContent: "center", paddingHorizontal: space.screen },
  row: { flexDirection: "row", alignItems: "center", gap: space.tight, paddingHorizontal: space.tight, paddingVertical: 6 },
  pieceRow: { paddingVertical: 10 },
  account: { flex: 1, flexDirection: "row", alignItems: "center", gap: space.medium },
  accountPressed: { flex: 1, flexDirection: "row", alignItems: "center", gap: space.medium, opacity: 0.5 },
  cover: { width: COVER_SIZE, height: COVER_SIZE, borderRadius: COVER_RADIUS, overflow: "hidden" },
  away: { opacity: 0 },
  names: { flex: 1 },
  nameLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  name: { flexShrink: 1 },
  numbers: { fontVariant: ["tabular-nums"] },
  // Keeps its width while its word changes, so nothing beside it moves.
  more: { minHeight: TOUCH, minWidth: TOUCH, alignItems: "center", justifyContent: "center" },
  morePressed: { minHeight: TOUCH, minWidth: TOUCH, alignItems: "center", justifyContent: "center", opacity: 0.5 },
  none: { padding: space.medium },
});
