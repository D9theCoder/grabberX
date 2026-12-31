import { askSetAccount } from "../../../../gallery/set-account-sheet";
import { FlashList } from "@shopify/flash-list";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Animated from "react-native-reanimated";
import { tileIds } from "@grabberx/shared/gallery/sections";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";
import { GALLERY_FILTERS } from "@grabberx/shared/lib/gallery";
import type { GalleryFilter, GallerySort, StoryView } from "@grabberx/shared/lib/gallery";
import { PHONE_PERMISSION_LABEL } from "@grabberx/shared/lib/mobile-actions";
import { offlineRelPath } from "@grabberx/shared/lib/offline";
import { mixedSiteNames } from "@grabberx/shared/lib/site-split";
import { siteDef } from "@grabberx/shared/lib/sites";
import { accountView, albumStories, fileOfTile, filesByAccount } from "../../../../core/library";
import type { GridRow } from "../../../../core/library";
import { keptAccountOf } from "../../../../core/keep";
import { allHere, isPhoneOnly } from "../../../../core/phone-files";
import { act, fetchAccountFacts } from "../../../../core/api";
import { counted } from "../../../../core/look";
import { whyNot } from "../../../../core/runs";
import { GridCell, GridMorph, GridReflow, GridRows } from "../../../../gallery/grid-morph";
import { GridTools, useGridFilter } from "../../../../gallery/grid-tools";
import { askAddFiles } from "../../../../gallery/own-files-sheet";
import { askKeep, keepAction } from "../../../../gallery/keep-sheet";
import { AccountMenu, RenameFolderSheet } from "../../../../gallery/menus";
import { useSplitFolder } from "../../../../gallery/split-sheet";
import { useDeleteFolder } from "../../../../gallery/use-delete-folder";
import { useDriveAhead } from "../../../../gallery/use-drive-ahead";
import { useMonthPill } from "../../../../gallery/month-pill";
import { useAlbumRoutes } from "../../../../gallery/album-origin";
import { leaveWithoutFlight, useAlbumFlight } from "../../../../gallery/use-album-flight";
import { MONTH_HEIGHT, Tile, TileRow, useTileSkin } from "../../../../gallery/tile";
import { useFileActions } from "../../../../gallery/use-file-actions";
import { useOpenViewer } from "../../../../gallery/use-open-viewer";
import { KEEPS_NO_PLACE, useGrid } from "../../../../gallery/use-grid";
import { usePrepareTile } from "../../../../gallery/use-prepare-tile";
import { HoldPreview } from "../../../../gallery/hold-preview";
import { useTileSelection } from "../../../../gallery/use-tile-selection";
import { Viewer } from "../../../../gallery/viewer";
import { linkedNow, nameShown, pausedNow } from "../../../../core/pc-queue";
import { supersede, useQueue, useRenamedTo } from "../../../../state/pc-queue";
import { changeOrQueue, queueRename, useChange } from "../../../../state/use-change";
import { useLibrary } from "../../../../state/library-context";
import { useAccountRuns } from "../../../../state/use-account-runs";
import { keptAccountState } from "../../../../state/kept-answers";
import { useAct, usePc } from "../../../../state/use-pc";
import { updateOnPhone } from "../../../../state/phone";
import { useUpdatesHere } from "../../../../state/use-updates-here";
import type { UpdateAnswer } from "../../../../state/phone";
import { useSettled } from "../../../../ui/apple-stack";
import type { StackNavigation } from "../../../../ui/apple-stack";
import { ActionBar, NOTICE_SPACE, ProblemNotice, SelectionBar } from "../../../../ui/bars";
import { TextButton } from "../../../../ui/controls";
import { openSettings } from "../../../../ui/go";
import { Header, LargeTitle, SelectHeader } from "../../../../ui/header";
import { MoreIcon, RefreshIcon, SaveIcon, ShareIcon, StarIcon, TrashIcon } from "../../../../ui/icons";
import { useLook } from "../../../../ui/look";
import { CalendarIcon, PauseBarsIcon, ReloadIcon, ResumeIcon } from "../../../../ui/menu-icons";
import { SheetRow } from "../../../../ui/overlays";
import { Portal } from "../../../../ui/portal";
import { Screen, usePullRefresh, useTopSpace } from "../../../../ui/screen";
import { SectionBar } from "../../../../ui/section-bar";
import { SplitButton } from "../../../../ui/split-button";
import { useTabScroll, useTabSpace } from "../../../../ui/tab-space";
import { Text } from "../../../../ui/text";
import { space, type, useColors } from "../../../../ui/theme";

/** After the way into an album has played. */
const OPENED_AFTER_MS = 600;

type MonthRow = Extract<GridRow, { type: "month" }>;

const rowKey = (row: GridRow) => row.key;
const rowType = (row: GridRow) => row.type;

export default function AccountScreen() {
  const { name, from } = useLocalSearchParams<{ name: string; from?: string }>();
  const { listing, refresh, markOpened, markSeen, albumRenamed, prefs, setColumns, access, changed, keptBy, pinFiles, keepAccount } = useLibrary();
  const columns = prefs.columns;
  const tabSpace = useTabSpace();
  const top = useTopSpace();
  const tabScrolled = useTabScroll();
  const pc = useAct();
  const { runs, reload: reloadRuns } = useAccountRuns();
  const running = runs.get(name);
  const updateLabel = running === undefined ? "Update" : running === "queued" ? "Queued" : "Running";
  const facts = usePc(
    `facts:${name}`,
    (session) => fetchAccountFacts(session, name),
    () => null,
  );
  /** What the PC says of the account, or said last. */
  const queue = useQueue();
  // Renamed on the PC now, after it waited: this screen goes on under the new name.
  const renamedTo = useRenamedTo(name);
  const listed = listing?.accounts.some(({ folder }) => folder === name);
  useEffect(() => {
    if (renamedTo && listed === false) router.setParams({ name: renamedTo });
  }, [renamedTo, listed]);
  const said = facts.data ?? keptAccountState(name);
  const about = said && { ...said, paused: said.paused === null ? null : pausedNow(queue, name, said.paused), needsAccount: said.needsAccount && linkedNow(queue, name) === null };
  const [renaming, setRenaming] = useState(false);
  const colors = useColors();
  const { glass, material } = useLook();
  const skin = useTileSkin();
  const { width } = useWindowDimensions();
  const actions = useFileActions();
  const [filter, setFilter] = useState<GalleryFilter>("all");
  const [storyView, setStoryView] = useState<StoryView | null>(null);
  const [sort, setSort] = useState<GallerySort>("newest");
  const [menu, setMenu] = useState(false);
  // The viewer keeps the files it opened with, so a refresh underneath can't change what is on screen.
  const viewer = useOpenViewer();
  // Noted once the album is in: it redraws every screen, which would hold up the way in. Not cancelled on the way out,
  // as an album left at once was still opened.
  useEffect(() => {
    setTimeout(() => markOpened(name), OPENED_AFTER_MS);
    // Files that came in while it was open were seen too: noted once the way out is over, for the same reason.
    return () => void setTimeout(() => markSeen(name), OPENED_AFTER_MS);
  }, [name, markOpened, markSeen]);

  const grouped = prefs.groupPosts;
  const stories = albumStories(listing, name, storyView);
  const account = listing?.accounts.find((item) => item.folder === name);
  const view = useMemo(
    () => (listing ? accountView(listing, name, { filter, stories: stories.view, sort, grouped }) : null),
    [listing, name, filter, stories.view, sort, grouped],
  );
  const grid = useGrid({ view, columns, width, topInset: top, bottomInset: tabSpace, onColumns: setColumns, mode: prefs.pinchMode });
  const { size, onScroll: gridScrolled } = grid;
  const month = useMonthPill(grid, top);
  const driveAhead = useDriveAhead(grid, view);
  const selection = useTileSelection({ view, grid, topInset: top, bottomInset: tabSpace });
  const { selecting, store: selectionStore, tiles, barHeight, stop: stopSelecting } = selection;
  const tools = { stories: stories.offered ? { view: stories.view, onView: setStoryView } : undefined, filters: GALLERY_FILTERS, filter: filter, onFilter: setFilter, sort: sort, onSort: setSort };
  const floatingFilter = useGridFilter<GalleryFilter>(grid, top, tools, selecting);
  const { follow: followMonth } = month;
  const { follow: followFilter } = floatingFilter;
  const follow = useCallback(() => {
    followMonth();
    followFilter();
  }, [followMonth, followFilter]);
  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      tabScrolled(event, gridScrolled(event));
      follow();
      driveAhead();
    },
    [gridScrolled, tabScrolled, follow, driveAhead],
  );
  const total = useMemo(() => {
    const own = (listing && filesByAccount(listing).get(name)) ?? [];
    return { files: own.length, bytes: own.reduce((sum, file) => sum + file.size, 0) };
  }, [listing, name]);
  const favorites = useMemo(() => new Set(account?.favorites), [account]);
  /** Set in Singles only. */
  const singles = account?.websites;

  const pullToRefresh = usePullRefresh(refresh, !selecting);
  const navigation = useNavigation<StackNavigation>();
  useAlbumFlight(name, view, grid, navigation, top, from === undefined && prefs.albumTransition === "flight");
  const goBack = useAlbumRoutes(name, from);
  // Rows off the screen wait for the way in, which the ones on it already make heavy.
  const settled = useSettled();

  // Tiles are memoized, so what they call must not change from one render to the next.
  const press = useRef<(index: number) => void>(() => {});
  press.current = (index) => {
    if (!view || selection.justMoved()) return;
    if (selecting) {
      const tile = tiles[index];
      if (tile) selection.toggle(tileIds(tile));
      return;
    }
    viewer.show(view, index);
  };
  const onPressTile = useCallback((index: number) => press.current(index), []);
  const prepareTile = usePrepareTile(view);

  const renderMonth = useCallback(
    (row: MonthRow) => (
      <SectionBar style={styles.month}>
        <Text accessibilityRole="header" numberOfLines={1} style={[type.title, { color: colors.ink, flex: 1 }]}>
          {row.title}
        </Text>
        <Text style={[type.small, styles.numbers, { color: colors.ink2 }]}>
          {counted(row.count, "file")}
        </Text>
      </SectionBar>
    ),
    [colors],
  );
  // The list redraws its rows when this changes, so it lists everything a row draws besides its own data.
  const renderRow = useCallback(
    ({ item: row }: { item: GridRow }) =>
      row.type === "month" ? (
        renderMonth(row)
      ) : (
        <TileRow>
          {row.tiles.map(({ tile, index }, column) => {
            const file = fileOfTile(view!, tile)!;
            return (
              <Tile
                key={column}
                tile={tile}
                file={file}
                index={index}
                size={size}
                skin={skin}
                favorite={favorites.has(tile.post.key)}
                website={singles?.[offlineRelPath(file.folder, file.filename)]}
                selecting={selecting}
                selection={selectionStore}
                onPress={onPressTile}
                onPressIn={selecting ? undefined : prepareTile}
              />
            );
          })}
        </TileRow>
      ),
    [view, size, skin, favorites, singles, selecting, selectionStore, renderMonth, onPressTile, prepareTile],
  );

  const chosen = selection.chosen();
  const chosenTiles = selection.chosenTiles();
  const none = chosen.length === 0;
  const blocked = actions.blockedFor(chosen);
  // Away from the PC a permission isn't what is missing.
  const lacking = (actions.away ? [] : [
    blocked.favorite ? { action: "Favorite", permission: PHONE_PERMISSION_LABEL.canFavorite } : null,
    blocked.remove ? { action: "Delete", permission: PHONE_PERMISSION_LABEL.canManageFiles } : null,
  ]).flatMap((item) => item ?? []);
  const barNote = blocked.transfer
    ? "These need your PC, and it can't be reached."
    : lacking.length > 0
      ? `For ${lacking.map((item) => item.action).join(" and ")}, turn on ${lacking.map((item) => `"${item.permission}"`).join(" and ")} for this phone on the PC.`
      : chosen.length > 1
        ? "Share sends one file at a time."
        : null;
  const all = (listing && filesByAccount(listing).get(name)) ?? [];
  const onlyHere = all.length > 0 && all.every((file) => isPhoneOnly(file.id));
  const mixed = about?.mixedSites;
  const subtitle = [
    singles ? "Single files from different websites" : mixed ? mixedSiteNames(mixed) : account?.site && account.site !== "url" ? siteDef(account.site).label : null,
    counted(total.files, "file"),
    formatBytes(total.bytes),
    about?.needsAccount ? "Account not set" : null,
    about?.paused ? "Automatic updates paused" : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const here = useUpdatesHere();
  /** Why Update can't be used now, or null when it can. */
  const updateBlocked = singles
    ? "Singles holds single files from different websites, so there is nothing to update."
    : here
      ? null
      : whyNot(pc.away, access, "canDownload");
  const { whyNotChange } = useChange();
  const setAccount = () => askSetAccount({ folder: name, say: pc.say, onSet: () => void facts.reload() });
  async function update() {
    // Nothing says whose posts these are, so that comes first.
    if (about?.needsAccount) {
      setAccount();
      return;
    }
    if (updateBlocked) {
      actions.say(updateBlocked, true);
      return;
    }
    await pc.perform<UpdateAnswer>(
      "update",
      (session) => (here ? updateOnPhone([name]) : act(session, { action: "account.update", account: name })),
      (done) =>
        here && done.started === 0
          ? "This phone is updating it already."
          : here
            ? "Updating on this phone. Follow it in History."
            : "Queued an update. Follow it in History.",
    );
    void reloadRuns();
  }

  async function setPaused(value: boolean) {
    await changeOrQueue(pc, {
      name: "pause",
      now: (session) => act(session, { action: "account.pause", account: name, paused: value }),
      later: { action: "account.pause", account: name, paused: value },
      done: () => (value ? "Automatic updates skip this account now." : "Automatic updates include this account again."),
      queued: value ? "Paused." : "Resumed.",
    });
    void facts.reload();
  }

  async function rename(to: string) {
    if (pc.away) return queueRename(pc, name, to, listing?.accounts.map(({ folder }) => folder) ?? []);
    const done = await pc.perform("rename", (session) => act(session, { action: "account.rename", account: name, to }));
    if (!done?.folder) return;
    supersede((change) => change.action === "account.rename" && change.account.toLowerCase() === name.toLowerCase());
    albumRenamed(name, done.folder);
    await changed();
    router.setParams({ name: done.folder });
  }

  const splitting = useSplitFolder(pc, () => void facts.reload());
  const deleteFolder = useDeleteFolder(pc, {
    leave: () => {
      leaveWithoutFlight(name);
      goBack.back();
    },
  });

  // The PC's header and toolbar. It scrolls away with the title, as the month titles need the room.
  const albumHeader = (
    <View style={{ paddingTop: top }}>
      <LargeTitle title={nameShown(queue, name)} subtitle={subtitle} />
      {material && !singles ? (
        <SplitButton
          label={updateLabel}
          icon={(color) => <ReloadIcon color={color} size={20} />}
          disabled={pc.busy !== null || running !== undefined}
          onPress={() => void update()}
          menuDisabled={pc.busy !== null}
          menuLabel="More ways to update"
          menu={(choose) => (
            <>
              <SheetRow label="Update settings…" icon={CalendarIcon} disabled={running !== undefined || updateBlocked !== null} hint={updateBlocked} onPress={choose(goBack.openLimits)} />
              <SheetRow
                label={about?.paused ? "Resume automatic updates" : "Pause automatic updates"}
                icon={about?.paused ? ResumeIcon : PauseBarsIcon}
                disabled={about?.paused === undefined || whyNotChange("canChangeSettings") !== null}
                hint={whyNotChange("canChangeSettings")}
                onPress={choose(() => void setPaused(!about?.paused))}
              />
            </>
          )}
          style={styles.update}
        />
      ) : null}
      {total.files > 0 ? (
        // Pinching the grid picks how many go across.
        <GridTools<GalleryFilter> {...tools} />
      ) : null}
    </View>
  );

  return (
    <View style={{ flex: 1 }}>
      <Screen
        header={
          selecting ? (
            <SelectHeader
              title={chosenTiles.length === 0 ? "Select items" : `${formatCount(chosenTiles.length)} selected`}
              onCancel={stopSelecting}
              onSelectAll={selection.selectAll}
            />
          ) : (
            <Header back={{ label: goBack.label, onPress: goBack.back }} middle={month.pill} settings={!glass && !material}>
              {/* The glass toolbar has the month in its middle, so Update is an icon there and Settings is in the menu. Material's
                  bar has the account's name, once the title has scrolled away, and Update is under that title. */}
              {material ? null : <TextButton
                label={glass ? undefined : updateLabel}
                accessibilityLabel={updateLabel}
                icon={glass ? <RefreshIcon color={colors.accent} /> : undefined}
                off={updateBlocked !== null}
                disabled={pc.busy !== null || running !== undefined}
                onPress={() => void update()}
              />}
              <TextButton
                label="Select"
                disabled={tiles.length === 0}
                onPress={selection.start}
              />
              <TextButton menu accessibilityLabel="Account options" icon={<MoreIcon color={colors.accent} />} onPress={() => setMenu(true)} />
            </Header>
          )
        }
        floating={
          <>
            {selecting ? (
              <SelectionBar note={barNote} onLayout={selection.onBarLayout}>
                <ActionBar
                  onBlocked={(why) => actions.say(why, true)}
                  actions={[
                    {
                      label: "Save to phone",
                      short: "Save",
                      icon: (color) => <SaveIcon color={color} />,
                      disabled: none || actions.busy,
                      blocked: blocked.transfer,
                      onPress: () => {
                        void actions.save(chosen);
                        stopSelecting();
                      },
                    },
                    keepAction({ chosen, pinned: prefs.keep.pinned, keptBy, pinFiles, say: actions.say, done: stopSelecting }),
                    {
                      label: "Share",
                      icon: (color) => <ShareIcon color={color} />,
                      disabled: none || actions.busy,
                      blocked: blocked.transfer ?? (chosen.length > 1 ? "Share sends one file at a time. Choose just one." : null),
                      onPress: () => {
                        void actions.share(chosen[0]!);
                        stopSelecting();
                      },
                    },
                    {
                      label: "Favorite",
                      icon: (color) => <StarIcon color={color} />,
                      disabled: chosenTiles.length === 0,
                      blocked: blocked.favorite,
                      onPress: () => {
                        void actions.favorite(
                          name,
                          [...new Set(chosenTiles.map((tile) => tile.post.key))],
                          true,
                        );
                        stopSelecting();
                      },
                    },
                    {
                      label: "Delete",
                      icon: (color) => <TrashIcon color={color} />,
                      danger: true,
                      disabled: none || actions.busy,
                      blocked: blocked.remove,
                      onPress: () => actions.remove(name, chosen, stopSelecting),
                    },
                  ]}
                />
              </SelectionBar>
            ) : null}
            {floatingFilter.button}
            <ProblemNotice message={actions.message ?? pc.message} above={selecting ? barHeight : undefined} />
          </>
        }
      >
        <GestureDetector gesture={selection.gesture}>
          <View {...grid.containerProps} style={styles.grid}>
            <Animated.View style={[styles.fill, grid.pinchStyle]}>
              <GridRows moving={grid.reflow !== null}>
                <FlashList
                  key={grid.listKey}
                  ref={grid.list}
                  onLoad={grid.onListLoad}
                  {...grid.startAt}
                  data={grid.rows}
                  scrollEnabled={!selection.dragging && !grid.pinching}
                  CellRendererComponent={GridCell}
                  keyExtractor={rowKey}
                  getItemType={rowType}
                  // Liquid Glass names the month in the toolbar instead; a pinned title would lie across the photos.
                  stickyHeaderIndices={glass ? undefined : grid.sticky}
                  drawDistance={settled ? size * 3 : 0}
                  maintainVisibleContentPosition={KEEPS_NO_PLACE}
                  onScroll={onScroll}
                  scrollEventThrottle={16}
                  contentContainerStyle={{ paddingBottom: NOTICE_SPACE + (selecting ? barHeight : tabSpace) }}
                  refreshControl={pullToRefresh}
                  ListHeaderComponent={<View onLayout={grid.onHeaderLayout}>{albumHeader}</View>}
                  ListEmptyComponent={
                    <Text style={[type.body, styles.empty, { color: colors.ink2 }]}>
                      {total.files === 0 ? "No files here yet." : stories.view === "all" ? "Nothing matches this filter. Choose All to see every file." : `None of the ${stories.view} match this filter. Choose All to see every file.`}
                    </Text>
                  }
                  renderItem={renderRow}
                />
              </GridRows>
            </Animated.View>
            {grid.morph ? (
              <GridMorph morph={grid.morph} renderMonth={renderMonth} header={albumHeader} />
            ) : grid.reflow ? (
              <GridReflow
                // A reflow that replaces one still moving starts from the beginning, not from where that one had got to.
                key={grid.reflow.id}
                reflow={grid.reflow}
                renderMonth={renderMonth}
                onDone={grid.endReflow}
              />
            ) : null}
          </View>
        </GestureDetector>
      </Screen>
      <AccountMenu
        open={menu}
        onClose={() => setMenu(false)}
        away={pc.away}
        busy={pc.busy !== null}
        paused={about?.paused ?? null}
        mixed={mixed}
        onlyHere={onlyHere}
        ownCopies={allHere(all)}
        kept={keptAccountOf(prefs.keep, name) !== null}
        empty={all.length === 0}
        onKeep={() => askKeep({ files: all, album: name, say: actions.say })}
        onLetGo={() => keepAccount(name, null)}
        onPause={(value) => void setPaused(value)}
        onSplit={() => splitting.ask(name, mixed)}
        onRename={() => setRenaming(true)}
        onDelete={() => deleteFolder(name)}
        onLimits={goBack.openLimits}
        onSettings={glass || material ? () => openSettings(navigation, true) : null}
        onAddFiles={() => askAddFiles(name, actions.say)}
        onSetAccount={singles ? null : setAccount}
        updateBlocked={updateBlocked}
        updating={running !== undefined}
      />
      {splitting.sheet}
      <RenameFolderSheet open={renaming} folder={nameShown(queue, name)} onClose={() => setRenaming(false)} onRename={(to) => void rename(to)} />
      {selection.preview ? (
        <Portal>
          <HoldPreview file={selection.preview} />
        </Portal>
      ) : null}
      {viewer.open ? (
        <Portal>
          <Viewer
            key={`${viewer.open.visit}.${viewer.open.generation}`}
            view={viewer.open.view}
            startIndex={viewer.open.index}
            actions={actions}
            hero={grid.hero}
            entrance={viewer.open.generation === 0}
            onClose={viewer.close}
            onDeleted={viewer.afterDelete}
          />
        </Portal>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  update: { paddingHorizontal: space.screen, paddingBottom: space.medium },
  fill: { flex: 1 },
  grid: { flex: 1, overflow: "hidden" },
  empty: { padding: space.screen },
  month: { flexDirection: "row", alignItems: "center", paddingHorizontal: space.screen, height: MONTH_HEIGHT },
  numbers: { fontVariant: ["tabular-nums"] },
});
