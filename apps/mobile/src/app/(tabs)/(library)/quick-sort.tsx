import { router, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ViewerFile } from "@grabberx/shared/gallery/sections";
import { settledPosts, tally } from "@grabberx/shared/gallery/triage";
import type { Decision, Verdict } from "@grabberx/shared/gallery/triage";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { deleteFiles, restoreFiles } from "../../../core/api";
import { allPostsOf, filesInOrder, newPostsOf } from "../../../core/new-posts";
import { phoneCopyOf } from "../../../core/phone-files";
import { SortStage } from "../../../gallery/sort-stage";
import { copyFor } from "../../../gallery/thumb";
import { useFileActions } from "../../../gallery/use-file-actions";
import { triggerHaptic } from "../../../state/haptics";
import { useLibrary, useMedia } from "../../../state/library-context";
import { prepare, releaseViewerMedia } from "../../../state/media-ready";
import { seePosts, useNewKeys } from "../../../state/new-posts";
import { ProblemNotice } from "../../../ui/bars";
import { PrimaryButton, SecondaryButton, TextButton } from "../../../ui/controls";
import { Header } from "../../../ui/header";
import { Screen, useTopSpace } from "../../../ui/screen";
import { useHideTabs } from "../../../ui/tab-space";
import { Text } from "../../../ui/text";
import { space, type, useColors } from "../../../ui/theme";

interface Pile {
  files: ViewerFile[];
  source: ReadonlyMap<string, OfflineIndexFile>;
}

/** One file at a time, each kept, starred or deleted with one press or one swipe. With a name it goes through that album. */
export default function QuickSortScreen() {
  const { name } = useLocalSearchParams<{ name?: string }>();
  const { listing, session, setFavorite, removeFiles, changed } = useLibrary();
  const { away } = useMedia();
  const unseen = useNewKeys();
  const top = useTopSpace();
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const actions = useFileActions();
  useHideTabs(true);
  // The files it began with, in the order they had: what was decided is counted along it.
  const [pile, setPile] = useState<Pile | null>(null);
  if (!pile && listing && (name || unseen)) {
    const found = name ? allPostsOf(listing, name) : newPostsOf(listing, unseen!);
    setPile({ files: filesInOrder(found, Date.now()), source: found.source });
  }
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const at = decisions.length;
  const file = pile?.files[at];
  const data = file && pile?.source.get(file.id);
  const isStarred = (of: ViewerFile) => listing?.accounts.find(({ folder }) => folder === of.account)?.favorites?.includes(of.postKey) ?? false;
  const blocked = actions.blockedFor(data ? [data] : []);

  useEffect(() => {
    if (!session || !pile) return;
    for (const next of pile.files.slice(at + 1, at + 3)) {
      const ahead = pile.source.get(next.id);
      if (ahead) prepare(session, ahead, copyFor(ahead), away);
    }
  }, [pile, at, session, away]);
  useEffect(() => releaseViewerMedia, []);

  // A post is told of once Undo can't reach it any more, and what is left when the screen goes.
  const place = useRef({ files: pile?.files ?? [], decided: at });
  useEffect(() => {
    place.current = { files: pile?.files ?? [], decided: at };
    if (pile) seePosts(settledPosts(pile.files, at));
  }, [pile, at]);
  useEffect(() => () => seePosts(settledPosts(place.current.files, place.current.decided, 0)), []);

  /** True when the file was decided about, and the next one comes. */
  const decide = useCallback(
    async (verdict: Verdict): Promise<boolean> => {
      if (!file || !data || !session || working.current) return false;
      const why = verdict === "favorite" ? blocked.favorite : verdict === "delete" ? blocked.remove : null;
      if (why) {
        actions.say(why, true);
        return false;
      }
      const next = (decision: Decision) => setDecisions((before) => [...before, decision]);
      triggerHaptic();
      if (verdict === "delete" && phoneCopyOf(data.id)) {
        // It has a copy of its own here that nothing brings back, so this one asks.
        actions.removeAll([data], () => next({ verdict }));
        return false;
      }
      working.current = true;
      setBusy(true);
      try {
        if (verdict === "favorite") {
          const starred = isStarred(file);
          if (!starred) await setFavorite(file.account, [file.postKey], true);
          next({ verdict, starred });
        } else if (verdict === "delete") {
          const result = await deleteFiles(session, file.account, [file.item.path]);
          if (result.deleted.length === 0) {
            if (result.unsure.length > 0) void changed().catch(() => {});
            actions.say(result.error ?? "That file couldn't be deleted. Close anything using it on the PC and try again.", true);
            return false;
          }
          removeFiles([data]);
          next({ verdict });
        } else next({ verdict });
        return true;
      } catch (error) {
        actions.say(error instanceof Error ? error.message : "That didn't work on the PC. Try again.", true);
        return false;
      } finally {
        working.current = false;
        setBusy(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `actions` and what is worked out from it are new in every render
    [file, data, session, listing, blocked.favorite, blocked.remove, setFavorite, removeFiles, changed],
  );

  async function undo() {
    const last = decisions.at(-1);
    const was = pile?.files[at - 1];
    if (!last || !was || !session || working.current) return;
    if (last.verdict === "delete" && phoneCopyOf(was.id)) return actions.say("This phone's own copy is gone for good, so that can't be undone here.", true);
    working.current = true;
    setBusy(true);
    try {
      if (last.verdict === "delete") {
        const result = await restoreFiles(session, was.account, [was.item.path]);
        if (result.restored.length === 0) return actions.say(result.error ?? "The file couldn't be brought back. Restore it from the Recycle Bin on the PC.", true);
        void changed().catch(() => {});
      }
      if (last.verdict === "favorite" && !last.starred) await setFavorite(was.account, [was.postKey], false);
      setDecisions((before) => before.slice(0, -1));
    } catch (error) {
      actions.say(error instanceof Error ? error.message : "That didn't work on the PC. Try again.", true);
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  const done = tally(decisions);
  const off = !file || busy || actions.busy;
  return (
    <Screen
      still
      header={
        <Header title="Quick sort" back={{ label: name ?? "New", onPress: () => (router.canGoBack() ? router.back() : router.replace("/")) }}>
          <TextButton label="Undo" disabled={at === 0 || busy} onPress={() => void undo()} />
        </Header>
      }
      floating={<ProblemNotice message={actions.message} />}
    >
      <View style={[styles.page, { paddingTop: top + space.small, paddingBottom: insets.bottom + space.medium }]}>
        {file && data && session ? (
          <SortStage key={file.id} name={file.item.name} data={data} session={session} onSwipe={decide} />
        ) : (
          <View style={styles.fill}>
            <Text style={[type.body, { color: colors.ink2 }]}>
              {!pile ? "Reading what is new…" : at === 0 ? "Nothing to sort. Posts that your updates bring in show up here." : "That was the last one."}
            </Text>
          </View>
        )}
        <View style={styles.words}>
          <Text numberOfLines={1} style={[type.small, styles.numbers, { color: colors.ink }]}>
            {file && pile ? `${formatCount(at + 1)} of ${formatCount(pile.files.length)} · ${file.account} · ${formatBytes(file.item.size)}${file.parts > 1 ? ` · ${file.part + 1} of ${file.parts} in this post` : ""}` : " "}
          </Text>
          {/* Its line is kept, so the picture never changes size when the first one is counted. */}
          <Text accessibilityLiveRegion="polite" numberOfLines={1} style={[type.small, styles.numbers, { color: colors.ink2 }]}>
            {done || "Swipe right to keep, up for a favorite, left to delete."}
          </Text>
        </View>
        <View style={styles.choices}>
          <SecondaryButton danger label="Delete" disabled={off} style={styles.choice} onPress={() => void decide("delete")} />
          <SecondaryButton label={file && isStarred(file) ? "Favorited" : "Favorite"} disabled={off} style={styles.choice} onPress={() => void decide("favorite")} />
          <PrimaryButton label="Keep" disabled={off} style={styles.choice} onPress={() => void decide("keep")} />
        </View>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  page: { flex: 1, paddingHorizontal: space.screen, gap: space.medium },
  words: { gap: 2 },
  numbers: { fontVariant: ["tabular-nums"] },
  choices: { flexDirection: "row", gap: space.small },
  choice: { flex: 1 },
});
