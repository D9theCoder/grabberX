import { FlashList } from "@shopify/flash-list";
import { router, useFocusEffect, useIsFocused } from "expo-router";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, RefreshControl, StyleSheet, View } from "react-native";
import type { ViewInstance } from "react-native";
import { formatCount } from "@/lib/format";
import { albumCards, sortCards } from "../../../core/library";
import type { AlbumCard } from "../../../core/library";
import { act } from "../../../core/pc";
import { updatedAllMessage } from "../../../core/runs";
import { rememberOpen, takeLeave } from "../../../gallery/album-flight";
import { LibraryMenu } from "../../../gallery/library-menu";
import { OfflineSheet } from "../../../gallery/offline-sheet";
import { Thumb, thumbOf } from "../../../gallery/thumb";
import { useLibrary } from "../../../state/library-context";
import { useAct } from "../../../state/use-pc";
import { TextButton } from "../../../ui/controls";
import { fly, holdAway, useAway, windowRect } from "../../../ui/flight";
import type { Flight } from "../../../ui/flight";
import { Header, LargeTitle } from "../../../ui/header";
import { MoreIcon, OfflineIcon, SettingsIcon } from "../../../ui/icons";
import { PressScale } from "../../../ui/motion";
import { NOTICE_SPACE, ProblemNotice } from "../../../ui/problem-notice";
import { Screen, useTopSpace } from "../../../ui/screen";
import { useTabScroll, useTabSpace } from "../../../ui/tab-space";
import { type, useColors, useShape } from "../../../ui/theme";
import { Text } from "../../../ui/text";

const cardKey = (card: AlbumCard) => card.folder;
// An album that moves to the front must not take the scroll position with it.
const STAY_PUT = { disabled: true };

export default function LibraryScreen() {
  const { listing, prefs, problem, refreshing, refresh, session, sync } = useLibrary();
  const covers = useRef(new Map<string, ViewInstance>());
  const shape = useShape();
  const colors = useColors();
  const tabSpace = useTabSpace();
  const top = useTopSpace();
  const onScroll = useTabScroll();
  const pc = useAct();
  const [menu, setMenu] = useState(false);
  const [offline, setOffline] = useState(false);
  // The spinner is for a pull; a refresh the app starts itself stays quiet.
  const [pulled, setPulled] = useState(false);

  const cards = useMemo(() => (listing ? albumCards(listing) : []), [listing]);
  const ranked = useMemo(() => sortCards(cards, prefs.sort, prefs.openedAt), [cards, prefs]);
  // Opening an album moves its card to the front; that waits until the album has faded in over the cards.
  const focused = useIsFocused();
  const [sorted, setSorted] = useState(ranked);
  useEffect(() => {
    if (focused) {
      setSorted(ranked);
      return;
    }
    const timer = setTimeout(() => setSorted(ranked), 600);
    return () => clearTimeout(timer);
  }, [ranked, focused]);
  const files = listing?.files.length ?? 0;
  const summary = listing
    ? `${formatCount(cards.length)} ${cards.length === 1 ? "account" : "accounts"}, ${formatCount(files)} ${files === 1 ? "file" : "files"}`
    : null;
  const openSettings = () => router.push("/settings");
  const checkAll = () =>
    void pc.perform(
      "update",
      (session) => act(session, { action: "accounts.update" }),
      (done) => updatedAllMessage(done.started, done.skipped),
    );

  // Back from an album: its cover flies from where its tile was into its card.
  const back = useRef<(() => (() => void) | undefined) | null>(null);
  back.current = () => {
    const left = takeLeave();
    const file = cards.find((card) => card.folder === left?.folder)?.cover;
    if (!left || !session || file?.id !== left.fileId) return;
    const release = holdAway(file.id);
    let flight: Flight | null = null;
    let cancelled = false;
    void (async () => {
      try {
        const rect = await windowRect(covers.current.get(left.folder) ?? null);
        if (cancelled || !rect) return;
        const source = thumbOf(file, session, sync, problem?.kind === "unreachable");
        flight = fly({ source, from: left.rect, to: rect, radiusTo: shape.cover });
        await flight.landed;
        if (cancelled) return;
        release();
        flight.end();
      } finally {
        release();
      }
    })();
    // Leaving again while the cover is in the air.
    return () => {
      cancelled = true;
      flight?.cancel();
      release();
    };
  };
  useFocusEffect(useCallback(() => back.current?.(), []));

  const open = useCallback(async (card: AlbumCard) => {
    const rect = card.cover ? await windowRect(covers.current.get(card.folder) ?? null) : null;
    if (rect) rememberOpen(card.folder, card.cover!.id, rect);
    router.push({ pathname: "/account/[name]", params: { name: card.folder } });
  }, []);
  const renderCard = useCallback(
    ({ item }: { item: AlbumCard }) => <Card card={item} covers={covers.current} onPress={open} />,
    [open],
  );

  return (
    <Screen
      header={
        <Header>
          <TextButton accessibilityLabel="Settings" icon={<SettingsIcon color={colors.accent} />} onPress={openSettings} />
          <TextButton accessibilityLabel="Offline on this phone" icon={<OfflineIcon color={colors.accent} />} onPress={() => setOffline(true)} />
          <TextButton accessibilityLabel="Library options" icon={<MoreIcon color={colors.accent} />} onPress={() => setMenu(true)} />
        </Header>
      }
      floating={<ProblemNotice message={pc.message} />}
    >
      <FlashList
        data={sorted}
        numColumns={2}
        keyExtractor={cardKey}
        renderItem={renderCard}
        maintainVisibleContentPosition={STAY_PUT}
        onScroll={onScroll}
        scrollEventThrottle={16}
        contentContainerStyle={{ paddingHorizontal: 9, paddingBottom: tabSpace + NOTICE_SPACE }}
        refreshControl={
          <RefreshControl
            refreshing={pulled}
            colors={[colors.accent]}
            progressViewOffset={top || undefined}
            onRefresh={() => {
              setPulled(true);
              void refresh().finally(() => setPulled(false));
            }}
          />
        }
        ListHeaderComponent={
          <View style={[styles.titleBlock, { paddingTop: top }]}>
            <LargeTitle title="Library" subtitle={summary} inset={false} />
          </View>
        }
        ListEmptyComponent={
          !listing && refreshing ? (
            <View style={styles.empty}>
              <ActivityIndicator color={colors.accent} />
              <Text style={[type.body, { color: colors.ink2 }]}>Reading your library</Text>
            </View>
          ) : listing && !problem ? (
            <Text style={[type.body, styles.emptyText, { color: colors.ink2 }]}>Nothing downloaded yet.</Text>
          ) : null
        }
      />
      <LibraryMenu open={menu} onClose={() => setMenu(false)} busy={pc.busy !== null} onCheckAll={checkAll} onSettings={openSettings} />
      <OfflineSheet open={offline} onClose={() => setOffline(false)} />
    </Screen>
  );
}

const Card = memo(function Card({
  card,
  covers,
  onPress,
}: {
  card: AlbumCard;
  /** Where each mounted card notes its cover, for the flight to and from the album. */
  covers: Map<string, ViewInstance>;
  onPress: (card: AlbumCard) => void;
}) {
  const colors = useColors();
  const shape = useShape();
  const away = useAway(card.cover?.id ?? "");
  const count = `${formatCount(card.files)} ${card.files === 1 ? "file" : "files"}`;
  const cover = useCallback(
    (view: ViewInstance | null) => {
      if (!view) return;
      covers.set(card.folder, view);
      return () => {
        // The list reuses cards, so another one may have taken this folder over by now.
        if (covers.get(card.folder) === view) covers.delete(card.folder);
      };
    },
    [covers, card.folder],
  );
  return (
    <PressScale accessibilityRole="button" accessibilityLabel={`${card.folder}, ${count}`} onPress={() => onPress(card)} style={styles.card}>
      <View ref={cover} collapsable={false} style={[styles.cover, { backgroundColor: colors.sunken, borderRadius: shape.cover }, away && styles.away]}>
        {card.cover ? <Thumb file={card.cover} /> : null}
      </View>
      <Text numberOfLines={1} style={[type.label, styles.name, { color: colors.ink }]}>
        {card.folder}
      </Text>
      <Text numberOfLines={1} style={[type.small, styles.numbers, { color: colors.ink2 }]}>
        {count}
      </Text>
    </PressScale>
  );
});

const styles = StyleSheet.create({
  titleBlock: { paddingHorizontal: 7 },
  numbers: { fontVariant: ["tabular-nums"] },
  empty: { alignItems: "center", gap: 12, paddingTop: 48 },
  emptyText: { paddingHorizontal: 7 },
  card: { paddingHorizontal: 7, paddingBottom: 20 },
  away: { opacity: 0 },
  cover: { width: "100%", aspectRatio: 1, overflow: "hidden" },
  name: { marginTop: 8 },
});
