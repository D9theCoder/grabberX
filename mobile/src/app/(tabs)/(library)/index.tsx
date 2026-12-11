import { FlashList } from "@shopify/flash-list";
import { router } from "expo-router";
import { useMemo, useState } from "react";
import { ActivityIndicator, Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import { formatCount } from "@/lib/format";
import { albumCards, sortCards } from "../../../core/library";
import type { AlbumCard } from "../../../core/library";
import { act } from "../../../core/pc";
import { updatedAllMessage } from "../../../core/runs";
import { LibraryMenu } from "../../../gallery/library-menu";
import { OfflineSheet } from "../../../gallery/offline-sheet";
import { Thumb } from "../../../gallery/thumb";
import { useLibrary } from "../../../state/library-context";
import { useAct } from "../../../state/use-pc";
import { TextButton } from "../../../ui/controls";
import { Header, LargeTitle } from "../../../ui/header";
import { MoreIcon, OfflineIcon, SettingsIcon } from "../../../ui/icons";
import { NOTICE_SPACE, ProblemNotice } from "../../../ui/problem-notice";
import { Screen, useTopSpace } from "../../../ui/screen";
import { useTabScroll, useTabSpace } from "../../../ui/tab-space";
import { type, useColors, useShape } from "../../../ui/theme";

export default function LibraryScreen() {
  const { listing, prefs, problem, refreshing, refresh, connection } = useLibrary();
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
  const sorted = useMemo(() => sortCards(cards, prefs.sort, prefs.openedAt), [cards, prefs]);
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
        onScroll={onScroll}
        scrollEventThrottle={16}
        data={sorted}
        numColumns={2}
        keyExtractor={(card) => card.folder}
        extraData={connection}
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
        renderItem={({ item }) => <Card card={item} />}
      />
      <LibraryMenu open={menu} onClose={() => setMenu(false)} busy={pc.busy !== null} onCheckAll={checkAll} onSettings={openSettings} />
      <OfflineSheet open={offline} onClose={() => setOffline(false)} />
    </Screen>
  );
}

function Card({ card }: { card: AlbumCard }) {
  const colors = useColors();
  const shape = useShape();
  const count = `${formatCount(card.files)} ${card.files === 1 ? "file" : "files"}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${card.folder}, ${count}`}
      onPress={() => router.push({ pathname: "/account/[name]", params: { name: card.folder } })}
      style={({ pressed }) => [styles.card, pressed && { transform: [{ scale: 0.97 }] }]}
    >
      <View style={[styles.cover, { backgroundColor: colors.sunken, borderRadius: shape.cover }]}>{card.cover ? <Thumb file={card.cover} /> : null}</View>
      <Text numberOfLines={1} style={[type.label, styles.name, { color: colors.ink }]}>
        {card.folder}
      </Text>
      <Text numberOfLines={1} style={[type.small, styles.numbers, { color: colors.ink2 }]}>
        {count}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  titleBlock: { paddingHorizontal: 7 },
  numbers: { fontVariant: ["tabular-nums"] },
  empty: { alignItems: "center", gap: 12, paddingTop: 48 },
  emptyText: { paddingHorizontal: 7 },
  card: { paddingHorizontal: 7, paddingBottom: 20 },
  cover: { width: "100%", aspectRatio: 1, overflow: "hidden" },
  name: { marginTop: 8 },
});
