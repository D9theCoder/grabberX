/** The PC's smoothed videos, as its Settings lists them: play one, have it on this phone, or clear what the PC keeps. */
import { Image } from "expo-image";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { formatBytes } from "@grabberx/shared/lib/format";
import { PHONE_PERMISSION_LABEL } from "@grabberx/shared/lib/mobile-actions";
import type { PhoneAction } from "@grabberx/shared/lib/mobile-actions";
import { downloadName, smoothRemoveLabel, smoothStateText } from "@grabberx/shared/lib/smooth-cache";
import type { SmoothItem } from "@grabberx/shared/lib/smooth-cache";
import { cachesCopies } from "../../modules/smooth-motion";
import { act, fetchSmoothLibrary, onlineThumbSource } from "../core/api";
import type { Session } from "../core/api";
import { IDLE_POLL_MS } from "../core/runs";
import { cacheHint, cacheLabel, listedItems } from "../core/smooth-copies";
import { toggleCached } from "../gallery/cache-smoothed";
import { useLibrary } from "../state/library-context";
import { checkCopies, useCachedCopies, useCopyState } from "../state/smooth-copies";
import { saveSmoothedToGallery } from "../state/storage";
import { useAct, usePc } from "../state/use-pc";
import { TextButton, Notice } from "../ui/controls";
import { Group, Row } from "../ui/group";
import { ChevronIcon } from "../ui/icons";
import { confirm } from "../ui/overlays";
import { Text } from "../ui/text";
import { space, TOUCH, type, useColors, useShape } from "../ui/theme";
import { SmoothedPlayer } from "./smoothed-player";

/** While something is being processed on the PC. */
const BUSY_POLL_MS = 2000;

const nameOf = (item: SmoothItem) => item.path.slice(item.path.lastIndexOf("/") + 1);
const working = (item: SmoothItem) => item.state === "processing" || item.state === "waiting";

/** `limit` lists that many, with a way to the screen that lists them all. */
export function ProcessedVideos({ limit }: { limit?: number }) {
  const { session, access, prefs, setVideoPrefs } = useLibrary();
  const colors = useColors();
  const pc = usePc("smooth", fetchSmoothLibrary, (data) => (data?.items.some(working) ? BUSY_POLL_MS : IDLE_POLL_MS));
  const { busy, message, say, perform, away } = useAct();
  const copies = useCachedCopies();
  const [playing, setPlaying] = useState<SmoothItem | null>(null);
  const [saving, setSaving] = useState(false);
  const library = pc.data ?? null;
  const title = limit === undefined ? undefined : "Processed videos";
  useFocusEffect(useCallback(() => void checkCopies(), []));

  if (!library && (copies.length === 0 || (!away && !pc.error))) {
    if (pc.data === null) return <Notice text="Update grabberX on the PC to see its processed videos here." />;
    return pc.error ? <Notice text={pc.error} action="Try again" onAction={() => void pc.reload()} /> : <ActivityIndicator color={colors.accent} />;
  }

  const locked = !access.canChangeSettings || away || busy !== null;
  const items = listedItems(library?.items ?? null, copies, away);
  const shown = items.slice(0, limit);
  const onPc = new Set(library?.items.map(({ id }) => id));
  const cached = new Set(copies.map(({ id }) => id));

  /** As the PC's own list downloads one: the copy, under the original's name and what made it. */
  async function save(item: SmoothItem) {
    if (!session || saving) return;
    setSaving(true);
    say("Saving the smoothed video to your phone…");
    try {
      const problem = await saveSmoothedToGallery(session, downloadName(item.path, item.madeWith), item.id);
      if (problem) say(problem, true);
      else say("Saved the smoothed video to your phone's photos.");
    } catch (error) {
      say(`Couldn't save the smoothed video. ${error instanceof Error ? error.message.split("\n")[0]!.slice(0, 120) : ""}`, true);
    } finally {
      setSaving(false);
    }
  }

  async function change(action: PhoneAction) {
    await perform(action.action, (session) => act(session, action));
    await pc.reload();
  }

  const used = library ? `${formatBytes(library.usedBytes)} of ${formatBytes(library.limitBytes)} used on the PC.` : "";
  const footer =
    away || !library
      ? "Your PC can't be reached, so only the videos cached on this phone are listed."
      : access.canChangeSettings
        ? used
        : `${used} To delete them, turn on "${PHONE_PERMISSION_LABEL.canChangeSettings}" for this phone on the PC.`;

  return (
    <>
      <Group title={title} status={message} footer={footer}>
        {items.length === 0 ? (
          away ? (
            <Row key="none" label="No cached videos" hint="Cache a processed video while your PC can be reached, and it plays here without it." />
          ) : (
            <Row key="none" label="No videos yet" hint="Turn smooth motion on for a video on the PC, and it is listed here." />
          )
        ) : null}
        {session
          ? shown.map((item) => {
              const reachable = item.state === "saved" && (cached.has(item.id) || (!away && onPc.has(item.id)));
              return (
                <VideoRow
                  key={item.id}
                  session={session}
                  item={item}
                  locked={locked}
                  onPlay={reachable ? () => setPlaying(item) : undefined}
                  onCache={reachable && cachesCopies ? () => toggleCached(session, item, say) : undefined}
                  onSave={reachable && !saving ? () => void save(item) : undefined}
                  onRemove={onPc.has(item.id) ? () => void change({ action: item.state === "saved" ? "smooth.delete" : "smooth.stop", id: item.id }) : undefined}
                />
              );
            })
          : null}
        {shown.length < items.length ? <MoreRow key="more" count={items.length} /> : null}
        {library?.items.some((item) => item.state === "saved") ? (
          <Row key="clear" label="Delete all saved videos">
            <TextButton
              label="Delete all"
              accessibilityLabel="Delete all processed videos"
              disabled={locked}
              onPress={() =>
                confirm({
                  title: "Delete all processed videos?",
                  body: `This frees ${formatBytes(library.usedBytes)} on the PC. Your original videos stay.`,
                  action: "Delete",
                  onConfirm: () => void change({ action: "smooth.clear" }),
                })
              }
            />
          </Row>
        ) : null}
      </Group>
      {playing && session ? (
        <SmoothedPlayer
          key={playing.id}
          session={session}
          item={playing}
          muted={prefs.videoMuted}
          message={message}
          saving={saving}
          onMuted={(videoMuted) => setVideoPrefs({ videoMuted })}
          onCache={() => toggleCached(session, playing, say)}
          onSave={() => void save(playing)}
          onClose={() => setPlaying(null)}
        />
      ) : null}
    </>
  );
}

function MoreRow({ count }: { count: number }) {
  const colors = useColors();
  const shape = useShape();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push("/processed")}
      style={({ pressed }) => [styles.more, { minHeight: shape.row, paddingHorizontal: shape.rowPadding }, pressed && styles.pressed]}
    >
      <Text style={[type.body, styles.fill, { color: colors.accent }]}>View all {count} videos</Text>
      <ChevronIcon color={colors.ink3} size={16} />
    </Pressable>
  );
}

function VideoRow({
  session,
  item,
  locked,
  onPlay,
  onCache,
  onSave,
  onRemove,
}: {
  session: Session;
  item: SmoothItem;
  locked: boolean;
  /** Only a saved video can be played, or had on the phone. */
  onPlay?: () => void;
  onCache?: () => void;
  onSave?: () => void;
  /** Absent for one that is only on this phone. */
  onRemove?: () => void;
}) {
  const colors = useColors();
  const shape = useShape();
  const cache = useCopyState(item.id);
  const [missing, setMissing] = useState(false);
  const label = smoothRemoveLabel(item.state);
  return (
    <View style={[styles.row, { paddingHorizontal: shape.rowPadding }]}>
      <View style={styles.line}>
        <Pressable
          accessibilityRole={onPlay ? "button" : undefined}
          accessibilityLabel={`${onPlay ? "Play " : ""}${item.account}, ${nameOf(item)}. ${item.madeWith}. ${smoothStateText(item)}`}
          disabled={!onPlay}
          onPress={onPlay}
          style={({ pressed }) => [styles.video, pressed && styles.pressed]}
        >
          <View style={[styles.poster, { backgroundColor: colors.fill }]}>
            {/* A video has no poster until the PC has made one from it. */}
            {missing ? null : (
              <Image
                source={onlineThumbSource(session, { account: item.account, folder: "", filename: item.path, v: item.version })}
                style={StyleSheet.absoluteFill}
                contentFit="cover"
                onError={() => setMissing(true)}
              />
            )}
          </View>
          <View style={styles.fill}>
            <Text numberOfLines={1} style={[type.label, { color: colors.ink }]}>
              {item.account}, {nameOf(item)}
            </Text>
            <Text numberOfLines={1} style={[type.small, { color: colors.ink2 }]}>
              {item.madeWith}
            </Text>
            <Text numberOfLines={2} style={[type.small, styles.state, { color: item.state === "failed" ? colors.danger : colors.ink2 }]}>
              {smoothStateText(item)}
            </Text>
          </View>
        </Pressable>
        {onRemove ? (
          <TextButton label={label} accessibilityLabel={`${label} ${nameOf(item)}`} disabled={locked} onPress={onRemove} style={styles.remove} />
        ) : null}
      </View>
      {/* Here for every state, so a row keeps its height when its video is finished. */}
      <View style={styles.line}>
        {cachesCopies ? (
          <TextButton
            label={cacheLabel(cache)}
            accessibilityLabel={`${cacheLabel(cache)}, ${nameOf(item)}. ${cacheHint(cache)}`}
            disabled={!onCache}
            onPress={() => onCache?.()}
            style={styles.action}
          />
        ) : null}
        <TextButton
          label="Save to Photos"
          accessibilityLabel={`Save ${nameOf(item)} to this phone's photos`}
          disabled={!onSave}
          onPress={() => onSave?.()}
          style={styles.action}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  more: { flexDirection: "row", alignItems: "center", gap: space.small, paddingVertical: 8 },
  row: { gap: 4, paddingVertical: 8 },
  line: { flexDirection: "row", alignItems: "center", gap: space.small },
  video: { flex: 1, flexDirection: "row", alignItems: "center", gap: space.medium },
  poster: { width: 64, height: 44, borderRadius: 6, overflow: "hidden" },
  state: { fontVariant: ["tabular-nums"] },
  // As wide as the longest of its words, so a change of word moves nothing.
  remove: { minWidth: 88, minHeight: TOUCH, justifyContent: "center" },
  action: { flex: 1, minHeight: TOUCH, justifyContent: "center" },
  pressed: { opacity: 0.6 },
});
