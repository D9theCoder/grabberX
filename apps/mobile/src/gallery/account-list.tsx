/** The Library as a list: the PC's table (`src/components/library-table.tsx`), one account to a row. */
import { FlashList } from "@shopify/flash-list";
import { router } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type { NativeScrollEvent, NativeSyntheticEvent, RefreshControlProps } from "react-native";
import { formatBytes, formatCount, formatRelative } from "@grabberx/shared/lib/format";
import { siteDef } from "@grabberx/shared/lib/sites";
import type { RunStatus, SiteId } from "@grabberx/shared/lib/spec";
import { act, fetchAccountStates } from "../core/api";
import type { AccountState } from "../core/api";
import { LIST_SORTS } from "../core/library";
import type { AlbumCard } from "../core/library";
import { needs, STATUS_WORD, updatedAllMessage } from "../core/runs";
import { useLibrary } from "../state/library-context";
import { useAccountRuns } from "../state/use-account-runs";
import { usePc } from "../state/use-pc";
import type { useAct } from "../state/use-pc";
import { NOTICE_SPACE } from "../ui/bars";
import { Checkbox } from "../ui/checkbox";
import { PrimaryButton, SecondaryButton, TextButton } from "../ui/controls";
import { MoreIcon, SettingsIcon } from "../ui/icons";
import { AlbumIcon, PauseBarsIcon, ReloadIcon, RenameIcon, ResumeIcon } from "../ui/menu-icons";
import { Menu, PromptSheet, SheetHeading, SheetRow } from "../ui/overlays";
import { useTabSpace } from "../ui/tab-space";
import { Text } from "../ui/text";
import { space, TOUCH, type, useColors, useShape } from "../ui/theme";
import { LIBRARY_ICONS } from "./menus";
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
  failed: (state) => state.lastRunFailed,
  paused: (state) => state.paused,
};

const rowKey = (card: AlbumCard) => card.folder;
const STAY_PUT = { disabled: true };

export function AccountList({
  cards,
  title,
  empty,
  pc,
  onScroll,
  refreshControl,
}: {
  /** In the order chosen. */
  cards: readonly AlbumCard[];
  /** The screen's large title, which scrolls with the list. */
  title: ReactNode;
  /** Shown when the library has nothing to list. */
  empty: ReactElement | null;
  pc: ReturnType<typeof useAct>;
  onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  refreshControl: ReactElement<RefreshControlProps>;
}) {
  const { listing, prefs, setSort, access, changed } = useLibrary();
  const colors = useColors();
  const shape = useShape();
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

  /** Null from a PC that can't say, undefined until it has answered. Either way no status is shown. */
  const known = useMemo(() => (states.data ? new Map(states.data.map((state) => [state.folder, state])) : null), [states.data]);
  const sites = useMemo(() => new Map(listing?.accounts.map((account) => [account.folder, account.site])), [listing]);
  const present = [...new Set(cards.flatMap((card) => sites.get(card.folder) ?? []))];
  const visible = cards.filter((card) => {
    if (siteFilter !== "all" && sites.get(card.folder) !== siteFilter) return false;
    if (statusFilter === "all" || !known) return true;
    const state = known.get(card.folder);
    return state !== undefined && MATCHES[statusFilter](state);
  });
  const chosen = cards.filter((card) => selected.has(card.folder)).map((card) => card.folder);
  const allSelected = visible.length > 0 && visible.every((card) => selected.has(card.folder));
  const stale = cards.filter((card) => known?.get(card.folder)?.upToDate === false && !known.get(card.folder)!.paused).map((card) => card.folder);

  const updateBlocked = pc.away ? "Can't reach your PC." : access.canDownload ? null : needs("canDownload");

  async function update(folders: string[] | undefined, done?: () => void) {
    if (updateBlocked) {
      pc.say(updateBlocked, true);
      return;
    }
    const answer = await pc.perform(
      "update",
      (session) => act(session, folders ? { action: "accounts.update", accounts: folders } : { action: "accounts.update" }),
      (result) => updatedAllMessage(result.started, result.skipped),
    );
    if (answer) done?.();
    void reloadRuns();
  }

  async function updateOne(folder: string) {
    if (updateBlocked) {
      pc.say(updateBlocked, true);
      return;
    }
    await pc.perform(
      "update",
      (session) => act(session, { action: "account.update", account: folder }),
      () => `Queued an update of ${folder}. Follow it in History.`,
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
    await changed();
    void reloadStates();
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

  const open = (folder: string) => router.push({ pathname: "/account/[name]", params: { name: folder } });
  const now = new Date(states.at || Date.now());

  function statusOf(folder: string, running: RunStatus | undefined): { text: string; danger?: boolean } {
    if (running) return { text: STATUS_WORD[running] };
    const state = known?.get(folder);
    if (!state) return { text: " " };
    const ran = state.lastRunAt ? formatRelative(state.lastRunAt, now) : "";
    if (state.paused) return { text: "Paused" };
    if (state.lastRunFailed) return { text: ran ? `Failed ${ran}` : "Failed", danger: true };
    if (state.upToDate) return { text: "Up to date" };
    return { text: ran ? `Last run ${ran}` : "No runs yet" };
  }

  function renderRow({ item: card, index }: { item: AlbumCard; index: number }) {
    const running = runs.get(card.folder);
    const status = statusOf(card.folder, running);
    const site = present.length > 1 ? sites.get(card.folder) : undefined;
    const meta = [`${formatCount(card.files)} ${card.files === 1 ? "file" : "files"}`, formatBytes(card.bytes), site ? siteDef(site).label : null]
      .filter(Boolean)
      .join(", ");
    const label = running === undefined ? "Update" : running === "queued" ? "Queued" : "Running";
    return (
      <View style={[styles.row, { borderRadius: shape.segment }, index % 2 === 0 && { backgroundColor: colors.sunken }]}>
        {/* Keyed, so a row taken over by another account doesn't animate from the last one's tick. */}
        <Checkbox key={card.folder} label={`Select ${card.folder}`} checked={selected.has(card.folder)} onChange={() => toggle(card.folder)} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${card.folder}, ${meta}, ${status.text}`}
          onPress={() => open(card.folder)}
          style={({ pressed }) => [styles.account, pressed && styles.pressed]}
        >
          <View style={[styles.cover, { backgroundColor: colors.fill }]}>{card.cover ? <Thumb file={card.cover} /> : null}</View>
          <View style={styles.names}>
            <Text numberOfLines={1} style={[type.label, { color: colors.ink }]}>
              {card.folder}
            </Text>
            <Text numberOfLines={1} style={[type.small, styles.numbers, { color: colors.ink2 }]}>
              {meta}
            </Text>
            <Text numberOfLines={1} style={[type.small, { color: status.danger ? colors.danger : colors.ink2 }]}>
              {status.text}
            </Text>
          </View>
        </Pressable>
        <TextButton
          label={label}
          accessibilityLabel={`${label} ${card.folder}`}
          off={updateBlocked !== null}
          disabled={pc.busy !== null || running !== undefined}
          onPress={() => void updateOne(card.folder)}
          style={styles.update}
        />
        <TextButton
          menu
          accessibilityLabel={`More actions for ${card.folder}`}
          icon={<MoreIcon color={colors.accent} />}
          onPress={() => setActing({ folder: card.folder, open: true })}
        />
      </View>
    );
  }

  const actingState = acting ? known?.get(acting.folder) : undefined;
  const why = (allowed: boolean, hint: string) => (pc.away ? "Can't reach your PC." : allowed ? null : hint);
  const close = () => setActing((current) => current && { ...current, open: false });
  const choose = (run: () => void) => () => {
    close();
    run();
  };
  const closePicker = () => setPicking((current) => current && { ...current, open: false });
  const pick = (run: () => void) => () => {
    closePicker();
    run();
  };

  return (
    <>
      <FlashList
        data={visible}
        keyExtractor={rowKey}
        renderItem={renderRow}
        extraData={[runs, known, selected, pc.busy, updateBlocked]}
        maintainVisibleContentPosition={STAY_PUT}
        onScroll={onScroll}
        scrollEventThrottle={16}
        refreshControl={refreshControl}
        contentContainerStyle={{ paddingHorizontal: space.small, paddingBottom: tabSpace + NOTICE_SPACE }}
        ListHeaderComponent={
          <View>
            {title}
            {cards.length > 0 ? (
              <View style={styles.toolbar}>
                <View style={styles.tools}>
                  <SecondaryButton
                    plain
                    label={LIST_SORTS.find((sort) => sort.value === prefs.sort)!.label}
                    onPress={() => setPicking({ what: "sort", open: true })}
                    style={styles.tool}
                  />
                  {known ? (
                    <SecondaryButton
                      plain
                      label={STATUS_FILTERS.find((filter) => filter.value === statusFilter)!.label}
                      onPress={() => setPicking({ what: "status", open: true })}
                      style={styles.tool}
                    />
                  ) : null}
                  {present.length > 1 ? (
                    <SecondaryButton
                      plain
                      label={siteFilter === "all" ? "All sites" : siteDef(siteFilter).label}
                      onPress={() => setPicking({ what: "site", open: true })}
                      style={styles.tool}
                    />
                  ) : null}
                </View>
                <View style={styles.tools}>
                  {chosen.length > 0 ? (
                    <>
                      <PrimaryButton
                        label={`Update selected (${formatCount(chosen.length)})`}
                        disabled={pc.busy !== null}
                        onPress={() => void update(chosen, () => setSelected(new Set()))}
                        style={styles.tool}
                      />
                      <SecondaryButton plain label="Clear" onPress={() => setSelected(new Set())} style={styles.tool} />
                    </>
                  ) : (
                    <>
                      <SecondaryButton label="Update all" disabled={pc.busy !== null} onPress={() => void update(undefined)} style={styles.tool} />
                      {stale.length > 0 && stale.length < cards.length ? (
                        <SecondaryButton
                          label={`Update stale (${formatCount(stale.length)})`}
                          disabled={pc.busy !== null}
                          onPress={() => void update(stale)}
                          style={styles.tool}
                        />
                      ) : null}
                    </>
                  )}
                </View>
                {visible.length > 0 ? (
                  <View style={[styles.heading, { borderBottomColor: colors.line }]}>
                    <Checkbox label="Select all visible accounts" checked={allSelected} onChange={toggleAll} />
                    <Text style={[type.small, styles.numbers, { color: colors.ink2 }]}>
                      {chosen.length > 0 ? `${formatCount(chosen.length)} selected` : "Select all"}
                    </Text>
                  </View>
                ) : null}
              </View>
            ) : null}
          </View>
        }
        ListEmptyComponent={cards.length > 0 ? <Text style={[type.body, styles.none, { color: colors.ink2 }]}>No accounts match these filters.</Text> : empty}
      />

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
              hint={why(access.canChangeSettings, needs("canChangeSettings"))}
              onPress={choose(() => void setPaused(acting.folder, !actingState?.paused))}
            />
            <SheetRow
              label="Rename…"
              icon={RenameIcon}
              disabled={pc.busy !== null || pc.away || !access.canManageFiles}
              hint={why(access.canManageFiles, needs("canManageFiles"))}
              onPress={choose(() => setRenaming(acting.folder))}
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

      <PromptSheet
        open={renaming !== null}
        onClose={() => setRenaming(null)}
        title="Rename folder"
        label="Folder name on the PC"
        initial={renaming ?? ""}
        action="Rename"
        hint="Favorites and download history move with it."
        onSubmit={(to) => renaming && void rename(renaming, to)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  toolbar: { gap: space.small, paddingBottom: space.tight },
  tools: { flexDirection: "row", flexWrap: "wrap", gap: space.small, paddingHorizontal: space.small },
  tool: { paddingHorizontal: space.screen, minHeight: TOUCH - 4 },
  heading: { flexDirection: "row", alignItems: "center", gap: space.small, paddingHorizontal: space.tight, borderBottomWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: "row", alignItems: "center", gap: space.tight, paddingHorizontal: space.tight, paddingVertical: 6 },
  account: { flex: 1, flexDirection: "row", alignItems: "center", gap: space.medium },
  pressed: { opacity: 0.5 },
  cover: { width: 40, height: 40, borderRadius: 6, overflow: "hidden" },
  names: { flex: 1 },
  numbers: { fontVariant: ["tabular-nums"] },
  // Keeps its width while its word changes, so nothing beside it moves.
  update: { minWidth: 72, justifyContent: "center" },
  none: { padding: space.medium },
});
