/** The Library as a list: the PC's table (`src/components/library-table.tsx`), one account to a row. */
import { FlashList } from "@shopify/flash-list";
import { router, useIsFocused } from "expo-router";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ComponentType, ReactElement } from "react";
import { Pressable, ScrollView, StyleSheet, useColorScheme, View } from "react-native";
import type { NativeScrollEvent, NativeSyntheticEvent, RefreshControlProps, TextStyle, ViewInstance, ViewStyle } from "react-native";
import { HOLD_MS } from "@grabberx/shared/gallery/hold-select";
import { HEALTH_COPY } from "@grabberx/shared/lib/account-health";
import { formatBytes, formatCount, formatRelative } from "@grabberx/shared/lib/format";
import type { Rect } from "@grabberx/shared/lib/motion-core";
import { siteDef } from "@grabberx/shared/lib/sites";
import type { RunStatus, SiteId } from "@grabberx/shared/lib/spec";
import { act, fetchAccountStates } from "../core/api";
import type { AccountState } from "../core/api";
import { filesByAccount, isNewAlbum, LIST_SORTS } from "../core/library";
import type { AlbumCard } from "../core/library";
import { counted } from "../core/look";
import { withAlpha } from "../core/material-color";
import { isPhoneOnly } from "../core/phone-files";
import { STATUS_WORD, updatedAllMessage, updatedHereMessage, whyNot } from "../core/runs";
import { phoneDownloadsAvailable } from "../../modules/phone-downloads";
import { updateOnPhone } from "../state/phone";
import type { UpdateAnswer } from "../state/phone";
import { useLibrary } from "../state/library-context";
import { useAccountRuns } from "../state/use-account-runs";
import { usePc } from "../state/use-pc";
import type { useAct } from "../state/use-pc";
import { rememberAnchor } from "../ui/anchor";
import { tick } from "../ui/menu-finger";
import { NOTICE_SPACE, SelectionBar } from "../ui/bars";
import { Checkbox } from "../ui/checkbox";
import { PILL_HEIGHT, PrimaryButton, SecondaryButton, TextButton } from "../ui/controls";
import { interruptLandings, useAway, windowRect } from "../ui/flight";
import { Glass, GlassRow } from "../ui/glass";
import { Capsule, LargeTitle } from "../ui/header";
import { CloseIcon, MoreIcon, SettingsIcon } from "../ui/icons";
import type { IconProps } from "../ui/icons";
import { useLook } from "../ui/look";
import { FilterChip, IconButton } from "../ui/material";
import { AlbumIcon, BinIcon, FilterIcon, GlobeIcon, PauseBarsIcon, ReloadIcon, RenameIcon, ResumeIcon, SortIcon } from "../ui/menu-icons";
import { afterClosing, Menu, SheetHeading, SheetRow } from "../ui/overlays";
import { Portal, useBackLayer } from "../ui/portal";
import { useHideTabs, useTabSpace } from "../ui/tab-space";
import { Text } from "../ui/text";
import { space, TOUCH, type, useColors, useShape } from "../ui/theme";
import { NewBadge } from "./album-card";
import { LIBRARY_ICONS, RenameFolderSheet } from "./menus";
import { useDeleteFolder } from "./use-delete-folder";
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
  needsUpdate: (state) => !state.upToDate,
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
const EMPTY_STATUS = { text: " ", danger: false };

function describeState(state: AccountState, now: Date): { text: string; danger: boolean } {
  const ran = state.lastRunAt ? formatRelative(state.lastRunAt, now) : "";
  // "Failed" alone says no more than the row's time does, so it keeps the old wording below.
  const health = state.health && state.health !== "failed" ? HEALTH_COPY[state.health].short : null;
  if (state.paused) return { text: health ? `Paused · ${health}` : "Paused", danger: false };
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
  cover: ViewStyle;
  ink: TextStyle;
  ink2: TextStyle;
  danger: TextStyle;
  ink3: TextStyle;
  /** The row's Update: a painted capsule in Liquid Glass, bare words elsewhere. */
  update: ViewStyle;
  updateWord: TextStyle;
  moreIcon: ReactElement;
}

export function AccountList({
  cards,
  summary,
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
  const { listing, prefs, setSort, access, changed, albumRenamed } = useLibrary();
  const colors = useColors();
  const shape = useShape();
  const dark = useColorScheme() === "dark";
  const { still, glass, material } = useLook();
  const focused = useIsFocused();
  const tabSpace = useTabSpace();
  const { runs, reload: reloadRuns } = useAccountRuns();
  const states = usePc("account-states", fetchAccountStates, () => null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [siteFilter, setSiteFilter] = useState<SiteId | "all">("all");
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  // What a menu shows stays while it closes; only `open` changes.
  const [picking, setPicking] = useState<{ what: "sort" | "status" | "site"; open: boolean } | null>(null);
  const [acting, setActing] = useState<{ folder: string; open: boolean } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);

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
      // Material's lists have no stripes.
      rowStriped: { borderRadius: shape.segment, backgroundColor: material ? undefined : colors.sunken },
      cover: { backgroundColor: colors.fill },
      ink: { color: colors.ink },
      ink2: { color: colors.ink2 },
      danger: { color: colors.danger },
      ink3: { color: colors.ink3 },
      update: glass ? { height: PILL_HEIGHT, borderRadius: PILL_HEIGHT / 2, backgroundColor: withAlpha(colors.ink, 0.07) } : {},
      updateWord: glass ? { color: colors.ink, fontWeight: "600" } : { color: colors.accent },
      moreIcon: <MoreIcon color={material ? colors.ink2 : colors.accent} />,
    }),
    [dark, still, glass, material, shape.segment, colors],
  );

  /** Null from a PC that can't say, undefined until it has answered. Either way no status is shown. */
  const known = useMemo(() => (states.data ? new Map(states.data.map((state) => [state.folder, state])) : null), [states.data]);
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
  const stale = useMemo(
    () => cards.filter((card) => known?.get(card.folder)?.upToDate === false && !known.get(card.folder)!.paused).map((card) => card.folder),
    [cards, known],
  );
  // When every account is stale, Update all in the header's menu says it already.
  const someStale = stale.length > 0 && stale.length < cards.length;
  const statusLabel = STATUS_FILTERS.find((filter) => filter.value === statusFilter)!.label;
  const sortLabel = LIST_SORTS.find((sort) => sort.value === prefs.sort)!.label;

  // Away from the PC the phone updates accounts itself.
  const here = pc.away && phoneDownloadsAvailable;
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

  async function updateOne(folder: string) {
    if (updateBlocked) {
      pc.say(updateBlocked, true);
      return;
    }
    await pc.perform<UpdateAnswer>(
      "update",
      (session) => (here ? updateOnPhone([folder]) : act(session, { action: "account.update", account: folder })),
      (done) =>
        !here
          ? `Queued an update of ${folder}. Follow it in History.`
          : done.started === 0
            ? `This phone is updating ${folder} already.`
            : `Updating ${folder} on this phone. Follow it in History.`,
    );
    void reloadRuns();
  }

  async function setPaused(folder: string, paused: boolean) {
    await pc.perform(
      "pause",
      (session) => act(session, { action: "account.pause", account: folder, paused }),
      () => (paused ? `Automatic updates skip ${folder} now.` : `Automatic updates include ${folder} again.`),
    );
    void reloadStates();
  }

  async function rename(folder: string, to: string) {
    const done = await pc.perform("rename", (session) => act(session, { action: "account.rename", account: folder, to }));
    if (!done?.folder) return;
    albumRenamed(folder, done.folder);
    await changed();
    void reloadStates();
  }

  /** An album only this phone has needs no PC to go. */
  const whyNotDelete = (folder: string) => {
    const files = (listing && filesByAccount(listing).get(folder)) ?? [];
    return files.length > 0 && files.every((file) => isPhoneOnly(file.id)) ? null : whyNot(pc.away, access, "canManageFiles");
  };
  const deleteFolder = useDeleteFolder(pc, { onDeleted: () => void reloadStates() });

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

  const open = (folder: string) => router.push({ pathname: "/account/[name]", params: { name: folder } });
  async function openRow(card: AlbumCard, cover: ViewInstance | null) {
    onOpen(card, card.cover ? await windowRect(cover) : null, COVER_RADIUS);
  }
  const now = useMemo(() => new Date(states.at || Date.now()), [states.at]);

  // Formatted once per library/state change so scrolling rows never call Intl number formatting or Date.parse.
  const showSite = present.length > 1;
  const metaByFolder = useMemo(() => {
    const map = new Map<string, string>();
    for (const card of cards) {
      const site = showSite ? sites.get(card.folder) : undefined;
      map.set(
        card.folder,
        [counted(card.files, "file"), formatBytes(card.bytes), site ? siteDef(site).label : null].filter(Boolean).join(", "),
      );
    }
    return map;
  }, [cards, sites, showSite]);

  // Accounts with files that came in since they were last opened.
  const fresh = useMemo(() => new Set(cards.filter((card) => isNewAlbum(card, prefs.seen)).map((card) => card.folder)), [cards, prefs.seen]);

  const statusByFolder = useMemo(() => {
    if (!known) return null;
    const map = new Map<string, { text: string; danger: boolean }>();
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
    updateOne,
    more: (folder: string) => setActing({ folder, open: true }),
  });
  latest.current = {
    toggle,
    toggleAll,
    update,
    openRow,
    onPressIn,
    updateOne,
    more: (folder: string) => setActing({ folder, open: true }),
  };
  const rowActions = useMemo<RowActions>(
    () => ({
      toggle: (folder) => latest.current.toggle(folder),
      open: (card, cover) => void latest.current.openRow(card, cover),
      ready: (card) => latest.current.onPressIn(card),
      update: (folder) => void latest.current.updateOne(folder),
      more: (folder) => latest.current.more(folder),
    }),
    [],
  );

  const busy = pc.busy !== null;
  const blocked = updateBlocked !== null;
  const extraData = useMemo(
    () => ({ runs, statusByFolder, metaByFolder, fresh, selected, busy, blocked, skin }),
    [runs, statusByFolder, metaByFolder, fresh, selected, busy, blocked, skin],
  );

  const renderRow = useCallback(
    ({ item: card, index }: { item: AlbumCard; index: number }) => {
      const running = runs.get(card.folder);
      const status = running ? { text: STATUS_WORD[running], danger: false } : (statusByFolder?.get(card.folder) ?? EMPTY_STATUS);
      return (
        <AccountRow
          card={card}
          striped={index % 2 === 0}
          meta={metaByFolder.get(card.folder) ?? ""}
          fresh={fresh.has(card.folder)}
          status={status.text}
          failed={status.danger}
          running={running}
          selected={selected.has(card.folder)}
          busy={busy}
          blocked={blocked}
          skin={skin}
          actions={rowActions}
        />
      );
    },
    [runs, statusByFolder, metaByFolder, fresh, selected, busy, blocked, skin, rowActions],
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
    const pickFrom = (what: "sort" | "status" | "site") => () => setPicking({ what, open: true });
    const heading = <LargeTitle title="Library" subtitle={subtitle} inset={false} />;
    if (cards.length === 0) return <View style={[styles.title, { paddingTop: top }]}>{heading}</View>;
    const sortTool = (
      // In Classic it says the order, until a filter's word needs the room.
      <Tool key="sort" menu icon={SortIcon} label={glass || filters ? undefined : sortLabel} accessibilityLabel={`Sort: ${sortLabel}`} onPress={pickFrom("sort")} />
    );
    const filterTools = [
      <Tool
        key="status"
        menu
        icon={FilterIcon}
        label={status && !glass ? statusLabel : undefined}
        on={status}
        accessibilityLabel={statusSpoken}
        disabled={!known}
        onPress={pickFrom("status")}
      />,
      showSite ? (
        <Tool key="site" menu icon={GlobeIcon} label={site && !glass ? siteLabel : undefined} on={site} accessibilityLabel={`Site: ${siteLabel}`} onPress={pickFrom("site")} />
      ) : null,
    ];
    const staleLabel = `Update stale (${formatCount(stale.length)})`;
    const staleSpoken = `Update ${counted(stale.length, "stale account")}`;
    const updateStale = () => void latest.current.update(stale);
    const updateAll = () => void latest.current.update(undefined);
    const updateAllTool = <Tool icon={ReloadIcon} accessibilityLabel="Update all" disabled={busy} onPress={updateAll} />;
    return (
      <View style={[styles.header, { paddingTop: top }]}>
        <View style={styles.title}>
          <View style={styles.fill}>{heading}</View>
          {/* One quiet body beside the title, which says in words what the filters that are on let through. */}
          {glass ? (
            <Capsule flat>
              {sortTool}
              {filterTools}
            </Capsule>
          ) : null}
        </View>
        {material ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chips} contentContainerStyle={styles.chipRow}>
            <FilterChip label={sortLabel} accessibilityLabel={`Sort: ${sortLabel}`} onPress={pickFrom("sort")} />
            <FilterChip label={status ? statusLabel : "Status"} accessibilityLabel={statusSpoken} on={status} disabled={!known} onPress={pickFrom("status")} />
            {showSite ? <FilterChip label={site ? siteLabel : "Site"} accessibilityLabel={`Site: ${siteLabel}`} on={site} onPress={pickFrom("site")} /> : null}
          </ScrollView>
        ) : glass ? null : (
          <View style={styles.tools}>
            {sortTool}
            <View style={styles.fill} />
            {filterTools}
          </View>
        )}
        {visible.length > 0 ? (
          <View style={[styles.heading, { borderBottomColor: colors.line }, !glass && !material && styles.ruled]}>
            <Checkbox label="Select all visible accounts" checked={allSelected} onChange={() => latest.current.toggleAll()} dark={dark} still={still} />
            <Text numberOfLines={1} style={[type.small, styles.fill, { color: colors.ink2 }]}>
              Select all
            </Text>
            {/* What to do with the chosen ones is in the bar at the bottom. */}
            {choosing ? null : material ? (
              <>
                {someStale ? <SecondaryButton label={staleLabel} accessibilityLabel={staleSpoken} disabled={busy} onPress={updateStale} /> : null}
                <IconButton label="Update all" icon={(color) => <ReloadIcon color={color} size={22} />} disabled={busy} onPress={updateAll} />
              </>
            ) : (
              <>
                {someStale ? <TextButton label={staleLabel} accessibilityLabel={staleSpoken} disabled={busy} onPress={updateStale} /> : null}
                {glass ? <Capsule flat>{updateAllTool}</Capsule> : updateAllTool}
              </>
            )}
          </View>
        ) : null}
      </View>
    );
  }, [subtitle, filters, top, cards.length, sortLabel, status, statusLabel, statusSpoken, known, showSite, site, siteLabel, stale, someStale, choosing, visible.length, allSelected, busy, glass, material, colors, dark, still]);

  const actingState = acting ? known?.get(acting.folder) : undefined;
  const close = () => setActing((current) => current && { ...current, open: false });
  const choose = afterClosing(close);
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
          onClear={() => setSelected(new Set())}
        />
      ) : null}

      <Menu open={picking?.open ?? false} onClose={closePicker}>
        {picking?.what === "sort" ? (
          <>
            <SheetHeading>Sort accounts</SheetHeading>
            {LIST_SORTS.map(({ value, label }) => (
              <SheetRow key={value} label={label} icon={LIBRARY_ICONS[value]} checked={prefs.sort === value} onPress={pick(() => setSort(value))} />
            ))}
          </>
        ) : picking?.what === "status" ? (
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

      <Menu open={acting?.open ?? false} onClose={close}>
        {acting ? (
          <>
            <SheetHeading exact>{acting.folder}</SheetHeading>
            <SheetRow label="Open" icon={AlbumIcon} onPress={choose(() => open(acting.folder))} />
            <SheetRow
              label="Update"
              icon={ReloadIcon}
              disabled={pc.busy !== null || runs.has(acting.folder) || updateBlocked !== null}
              hint={updateBlocked}
              onPress={choose(() => void updateOne(acting.folder))}
            />
            <SheetRow
              label={actingState?.paused ? "Resume updates" : "Pause updates"}
              icon={actingState?.paused ? ResumeIcon : PauseBarsIcon}
              disabled={pc.busy !== null || pc.away || !actingState || !access.canChangeSettings}
              hint={whyNot(pc.away, access, "canChangeSettings")}
              onPress={choose(() => void setPaused(acting.folder, !actingState?.paused))}
            />
            <SheetRow
              label="Rename…"
              icon={RenameIcon}
              disabled={pc.busy !== null || pc.away || !access.canManageFiles}
              hint={whyNot(pc.away, access, "canManageFiles")}
              onPress={choose(() => setRenaming(acting.folder))}
            />
            <SheetRow
              danger
              label="Delete folder"
              icon={BinIcon}
              disabled={pc.busy !== null || runs.has(acting.folder) || whyNotDelete(acting.folder) !== null}
              hint={whyNotDelete(acting.folder)}
              onPress={choose(() => deleteFolder(acting.folder))}
            />
            <SheetRow
              label="Download with options"
              icon={SettingsIcon}
              onPress={choose(() =>
                router.push({
                  pathname: "/download",
                  params: { account: acting.folder, site: sites.get(acting.folder) ?? "x", asked: String(Date.now()) },
                }),
              )}
            />
          </>
        ) : null}
      </Menu>

      <RenameFolderSheet
        open={renaming !== null}
        folder={renaming ?? ""}
        onClose={() => setRenaming(null)}
        onRename={(to) => renaming && void rename(renaming, to)}
      />
    </>
  );
}

/** An icon of the list's own tools: in the toolbar's ink on Liquid Glass's capsule, in the accent on a plain page. */
function Tool({
  icon: Icon,
  disabled,
  ...button
}: {
  icon: ComponentType<IconProps>;
  label?: string;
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
 * What to do with the chosen accounts, in the tab bar's place: the way out, how many, and the update. Liquid Glass
 * floats the three over the list, Classic lays them on a toolbar, and Material on its bottom app bar.
 */
function ChosenBar({ count, busy, onUpdate, onClear }: { count: number; busy: boolean; onUpdate: () => void; onClear: () => void }) {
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
            <PrimaryButton label={label} accessibilityLabel={spoken} disabled={busy} onPress={onUpdate} />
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
                <TextButton label={label} accessibilityLabel={spoken} icon={<ReloadIcon color={colors.ink} />} disabled={busy} onPress={onUpdate} />
              </Capsule>
            </View>
          </GlassRow>
        ) : (
          <View style={[styles.chosen, styles.between]}>
            <TextButton label="Clear" accessibilityLabel="Clear selection" onPress={onClear} />
            {words}
            <TextButton label={label} accessibilityLabel={spoken} disabled={busy} onPress={onUpdate} />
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
  update: (folder: string) => void;
  more: (folder: string) => void;
}

const accountStyle = ({ pressed }: { pressed: boolean }) => (pressed ? styles.accountPressed : styles.account);
const updateStyle = ({ pressed }: { pressed: boolean }) => (pressed ? styles.updatePressed : styles.update);
const moreStyle = ({ pressed }: { pressed: boolean }) => (pressed ? styles.morePressed : styles.more);

/** One account, as a row of the PC's table. Uses plain pressables so scrolling rows hold no Reanimated or gesture work. */
const AccountRow = memo(function AccountRow({
  card,
  striped,
  meta,
  fresh,
  status,
  failed,
  running,
  selected,
  busy,
  blocked,
  skin,
  actions,
}: {
  card: AlbumCard;
  striped: boolean;
  meta: string;
  /** Files came in since it was last opened. */
  fresh: boolean;
  status: string;
  failed: boolean;
  running: RunStatus | undefined;
  selected: boolean;
  busy: boolean;
  blocked: boolean;
  skin: RowSkin;
  actions: RowActions;
}) {
  const cover = useRef<ViewInstance>(null);
  const more = useRef<ViewInstance>(null);
  const row = useRef<ViewInstance>(null);
  // Hidden while its copy flies into the album, as a grid card's cover is.
  const away = useAway(card.cover?.id ?? "");
  const { folder } = card;
  useEffect(() => {
    const view = cover.current;
    if (!view) return;
    rowCovers.set(folder, view);
    return () => {
      // The list reuses rows, so another one may have taken this folder over by now.
      if (rowCovers.get(folder) === view) rowCovers.delete(folder);
    };
  }, [folder]);
  const label = running === undefined ? "Update" : running === "queued" ? "Queued" : "Running";
  const updateDisabled = busy || running !== undefined;
  return (
    <View ref={row} collapsable={false} style={[styles.row, striped ? skin.rowStriped : skin.row]}>
      <Checkbox subject={folder} label={`Select ${folder}`} checked={selected} onChange={() => actions.toggle(folder)} dark={skin.dark} still={skin.still} />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${folder}, ${meta}${fresh ? ", new files" : ""}, ${status}`}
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
            <Text numberOfLines={1} style={[type.label, styles.name, skin.ink]}>
              {folder}
            </Text>
            {fresh ? <NewBadge /> : null}
          </View>
          <Text numberOfLines={1} style={[type.small, styles.numbers, skin.ink2]}>
            {meta}
          </Text>
          <Text numberOfLines={1} style={[type.small, failed ? skin.danger : skin.ink2]}>
            {status}
          </Text>
        </View>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label} ${folder}`}
        accessibilityState={{ disabled: updateDisabled }}
        disabled={updateDisabled}
        onPress={() => actions.update(folder)}
        style={updateStyle}
      >
        <View style={[styles.updateFace, skin.update]}>
          <Text style={[type.label, skin.updateWord, (updateDisabled || blocked) && skin.ink3]}>{label}</Text>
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
        {skin.moreIcon}
      </Pressable>
    </View>
  );
});

const styles = StyleSheet.create({
  header: { gap: space.tight, paddingBottom: space.tight },
  title: { flexDirection: "row", alignItems: "center", gap: space.small, paddingHorizontal: space.small },
  tools: { flexDirection: "row", alignItems: "center" },
  // To the screen's edges, so a chip scrolls off it and not under a margin.
  chips: { marginHorizontal: -space.small },
  chipRow: { gap: space.small, paddingHorizontal: space.screen, paddingVertical: space.small },
  fill: { flex: 1 },
  // As tall as Material's icon button, so nothing moves as it goes while accounts are chosen.
  heading: { minHeight: TOUCH + 4, flexDirection: "row", alignItems: "center", gap: space.tight, paddingHorizontal: space.tight },
  ruled: { borderBottomWidth: StyleSheet.hairlineWidth },
  chosen: { minHeight: TOUCH, flexDirection: "row", alignItems: "center", gap: space.small, paddingHorizontal: space.small },
  between: { justifyContent: "space-between" },
  count: { fontWeight: "600", fontVariant: ["tabular-nums"] },
  countGlass: { height: TOUCH, justifyContent: "center", paddingHorizontal: space.screen },
  row: { flexDirection: "row", alignItems: "center", gap: space.tight, paddingHorizontal: space.tight, paddingVertical: 6 },
  account: { flex: 1, flexDirection: "row", alignItems: "center", gap: space.medium },
  accountPressed: { flex: 1, flexDirection: "row", alignItems: "center", gap: space.medium, opacity: 0.5 },
  cover: { width: COVER_SIZE, height: COVER_SIZE, borderRadius: COVER_RADIUS, overflow: "hidden" },
  away: { opacity: 0 },
  names: { flex: 1 },
  nameLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  name: { flexShrink: 1 },
  numbers: { fontVariant: ["tabular-nums"] },
  // Keeps its width while its word changes, so nothing beside it moves.
  update: { minHeight: TOUCH, justifyContent: "center" },
  updatePressed: { minHeight: TOUCH, justifyContent: "center", opacity: 0.5 },
  updateFace: { minWidth: 76, alignItems: "center", justifyContent: "center", paddingHorizontal: 12 },
  more: { minHeight: TOUCH, minWidth: TOUCH, alignItems: "center", justifyContent: "center" },
  morePressed: { minHeight: TOUCH, minWidth: TOUCH, alignItems: "center", justifyContent: "center", opacity: 0.5 },
  none: { padding: space.medium },
});
