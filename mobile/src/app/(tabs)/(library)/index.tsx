import { router, useFocusEffect, useIsFocused } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import type { ViewInstance } from "react-native";
import Animated, { LinearTransition } from "react-native-reanimated";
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
import { fly, setAway, useAway, windowRect } from "../../../ui/flight";
import { Header, LargeTitle } from "../../../ui/header";
import { MoreIcon, OfflineIcon, SettingsIcon } from "../../../ui/icons";
import { PressScale, SPRING } from "../../../ui/motion";
import { NOTICE_SPACE, ProblemNotice } from "../../../ui/problem-notice";
import { Screen, useTopSpace } from "../../../ui/screen";
import { useTabScroll, useTabSpace } from "../../../ui/tab-space";
import { type, useColors, useShape } from "../../../ui/theme";
import { Text } from "../../../ui/text";

// Cards that change places when the order changes travel there.
const reorder = LinearTransition.springify().mass(1).stiffness(SPRING.release.stiffness).damping(SPRING.release.damping);

export default function LibraryScreen() {
  const { listing, prefs, problem, refreshing, refresh, session, sync } = useLibrary();
  const { width } = useWindowDimensions();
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
  const back = useRef<(() => Promise<void>) | null>(null);
  back.current = async () => {
    const left = takeLeave();
    const file = cards.find((card) => card.folder === left?.folder)?.cover;
    if (!left || !session || file?.id !== left.fileId) return;
    setAway(file.id);
    const rect = await windowRect(covers.current.get(left.folder) ?? null);
    if (rect) {
      const source = thumbOf(file, session, sync, problem?.kind === "unreachable");
      const flight = fly({ source, from: left.rect, to: rect, radiusTo: shape.cover });
      await flight.landed;
      setAway(null);
      flight.end();
    } else {
      setAway(null);
    }
  };
  useFocusEffect(
    useCallback(() => {
      void back.current?.();
    }, []),
  );

  const open = async (card: AlbumCard) => {
    const rect = card.cover ? await windowRect(covers.current.get(card.folder) ?? null) : null;
    if (rect) rememberOpen(card.folder, card.cover!.id, rect);
    router.push({ pathname: "/account/[name]", params: { name: card.folder } });
  };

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
      <ScrollView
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
      >
        <View style={[styles.titleBlock, { paddingTop: top }]}>
          <LargeTitle title="Library" subtitle={summary} inset={false} />
        </View>
        {sorted.length > 0 ? (
          <View style={styles.cards}>
            {sorted.map((card) => (
              <Animated.View key={card.folder} layout={reorder} style={{ width: (width - 18) / 2 }}>
                <Card
                  card={card}
                  cover={(view) => {
                    if (view) covers.current.set(card.folder, view);
                    else covers.current.delete(card.folder);
                  }}
                  onPress={() => void open(card)}
                />
              </Animated.View>
            ))}
          </View>
        ) : !listing && refreshing ? (
          <View style={styles.empty}>
            <ActivityIndicator color={colors.accent} />
            <Text style={[type.body, { color: colors.ink2 }]}>Reading your library</Text>
          </View>
        ) : listing && !problem ? (
          <Text style={[type.body, styles.emptyText, { color: colors.ink2 }]}>Nothing downloaded yet.</Text>
        ) : null}
      </ScrollView>
      <LibraryMenu open={menu} onClose={() => setMenu(false)} busy={pc.busy !== null} onCheckAll={checkAll} onSettings={openSettings} />
      <OfflineSheet open={offline} onClose={() => setOffline(false)} />
    </Screen>
  );
}

function Card({ card, cover, onPress }: { card: AlbumCard; cover: (view: ViewInstance | null) => void; onPress: () => void }) {
  const colors = useColors();
  const shape = useShape();
  const away = useAway(card.cover?.id ?? "");
  const count = `${formatCount(card.files)} ${card.files === 1 ? "file" : "files"}`;
  return (
    <PressScale accessibilityRole="button" accessibilityLabel={`${card.folder}, ${count}`} onPress={onPress} style={styles.card}>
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
}

const styles = StyleSheet.create({
  titleBlock: { paddingHorizontal: 7 },
  numbers: { fontVariant: ["tabular-nums"] },
  empty: { alignItems: "center", gap: 12, paddingTop: 48 },
  emptyText: { paddingHorizontal: 7 },
  cards: { flexDirection: "row", flexWrap: "wrap" },
  card: { paddingHorizontal: 7, paddingBottom: 20 },
  away: { opacity: 0 },
  cover: { width: "100%", aspectRatio: 1, overflow: "hidden" },
  name: { marginTop: 8 },
});
