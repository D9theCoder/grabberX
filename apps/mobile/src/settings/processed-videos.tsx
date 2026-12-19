/** The PC's smoothed videos, as its Settings lists them: play one, or clear what the PC keeps. */
import { Image } from "expo-image";
import { router } from "expo-router";
import { setStatusBarStyle } from "expo-status-bar";
import { useVideoPlayer, VideoView } from "expo-video";
import { useEvent } from "expo";
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { formatBytes } from "@grabberx/shared/lib/format";
import { PHONE_PERMISSION_LABEL } from "@grabberx/shared/lib/mobile-actions";
import type { PhoneAction } from "@grabberx/shared/lib/mobile-actions";
import { downloadName, smoothRemoveLabel, smoothStateText } from "@grabberx/shared/lib/smooth-cache";
import type { SmoothItem } from "@grabberx/shared/lib/smooth-cache";
import { act, fetchSmoothLibrary, onlineThumbSource } from "../core/api";
import type { Session } from "../core/api";
import { IDLE_POLL_MS } from "../core/runs";
import { useLibrary } from "../state/library-context";
import { bufferFor, savedCopyClip } from "../state/media-ready";
import { saveSmoothedToGallery } from "../state/storage";
import { useAct, usePc } from "../state/use-pc";
import { TextButton, Notice } from "../ui/controls";
import { Group, Row } from "../ui/group";
import { ChevronIcon, CloseIcon } from "../ui/icons";
import { confirm } from "../ui/overlays";
import { Portal, useBackLayer } from "../ui/portal";
import { Text } from "../ui/text";
import { ON_STAGE, space, STAGE, TOUCH, type, useColors, useShape } from "../ui/theme";

/** While something is being processed on the PC. */
const BUSY_POLL_MS = 2000;

const nameOf = (item: SmoothItem) => item.path.slice(item.path.lastIndexOf("/") + 1);
const working = (item: SmoothItem) => item.state === "processing" || item.state === "waiting";

/** `limit` lists that many, with a way to the screen that lists them all. */
export function ProcessedVideos({ limit }: { limit?: number }) {
  const { session, access } = useLibrary();
  const colors = useColors();
  const pc = usePc("smooth", fetchSmoothLibrary, (data) => (data?.items.some(working) ? BUSY_POLL_MS : IDLE_POLL_MS));
  const { busy, message, say, perform, away } = useAct();
  const [playing, setPlaying] = useState<SmoothItem | null>(null);
  const [saving, setSaving] = useState(false);
  const library = pc.data;
  const title = limit === undefined ? undefined : "Processed videos";

  if (library === null) return <Notice text="Update grabberX on the PC to see its processed videos here." />;
  if (!library) {
    return pc.error ? <Notice text={pc.error} action="Try again" onAction={() => void pc.reload()} /> : <ActivityIndicator color={colors.accent} />;
  }

  const locked = !access.canChangeSettings || away || busy !== null;
  const shown = library.items.slice(0, limit);
  const saved = library.items.some((item) => item.state === "saved");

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

  const used = `${formatBytes(library.usedBytes)} of ${formatBytes(library.limitBytes)} used on the PC.`;
  const footer = access.canChangeSettings ? used : `${used} To delete them, turn on "${PHONE_PERMISSION_LABEL.canChangeSettings}" for this phone on the PC.`;

  return (
    <>
      <Group title={title} status={message} footer={footer}>
        {library.items.length === 0 ? (
          <Row key="none" label="No videos yet" hint="Turn smooth motion on for a video on the PC, and it is listed here." />
        ) : null}
        {session
          ? shown.map((item) => (
              <VideoRow
                key={item.id}
                session={session}
                item={item}
                locked={locked}
                onPlay={item.state === "saved" && !away ? () => setPlaying(item) : undefined}
                onSave={item.state === "saved" && !away ? () => void save(item) : undefined}
                saving={saving}
                onRemove={() => void change({ action: item.state === "saved" ? "smooth.delete" : "smooth.stop", id: item.id })}
              />
            ))
          : null}
        {shown.length < library.items.length ? <MoreRow key="more" count={library.items.length} /> : null}
        {saved ? (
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
      {playing && session ? <Player key={playing.id} session={session} item={playing} onClose={() => setPlaying(null)} /> : null}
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
      style={({ pressed }) => [styles.row, { minHeight: shape.row, paddingHorizontal: shape.rowPadding }, pressed && styles.pressed]}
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
  onSave,
  saving,
  onRemove,
}: {
  session: Session;
  item: SmoothItem;
  locked: boolean;
  /** Only a saved video can be played, or saved to the phone. */
  onPlay?: () => void;
  onSave?: () => void;
  saving: boolean;
  onRemove: () => void;
}) {
  const colors = useColors();
  const shape = useShape();
  const [missing, setMissing] = useState(false);
  const label = smoothRemoveLabel(item.state);
  return (
    <View style={[styles.row, { paddingHorizontal: shape.rowPadding }]}>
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
      {onSave ? (
        <TextButton label="Save" accessibilityLabel={`Save ${nameOf(item)} to this phone`} disabled={saving} onPress={onSave} style={styles.remove} />
      ) : null}
      <TextButton label={label} accessibilityLabel={`${label} ${nameOf(item)}`} disabled={locked} onPress={onRemove} style={styles.remove} />
    </View>
  );
}

/** The saved copy over the whole screen. It already has its extra frames, so the phone's smooth motion stays off it. */
function Player({ session, item, onClose }: { session: Session; item: SmoothItem; onClose: () => void }) {
  useBackLayer(true, onClose);
  const insets = useSafeAreaInsets();
  const source = useMemo(() => savedCopyClip(session, item.id), [session, item.id]);
  const player = useVideoPlayer(source, (made) => {
    bufferFor(made, source);
    made.preservesPitch = true;
    made.play();
  });
  const { status } = useEvent(player, "statusChange", { status: player.status });
  useEffect(() => {
    setStatusBarStyle("light");
    return () => setStatusBarStyle("auto");
  }, []);
  return (
    <Portal>
      <View accessibilityViewIsModal style={[StyleSheet.absoluteFill, styles.stage]}>
        <VideoView player={player} style={StyleSheet.absoluteFill} contentFit="contain" />
        {status === "error" ? <Text style={[type.small, styles.failed]}>This video couldn&apos;t be played.</Text> : null}
        <View style={[styles.close, { top: insets.top + space.tight }]}>
          <TextButton accessibilityLabel="Close" icon={<CloseIcon color={ON_STAGE} />} onPress={onClose} />
        </View>
      </View>
    </Portal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: space.small, paddingVertical: 8 },
  video: { flex: 1, flexDirection: "row", alignItems: "center", gap: space.medium },
  poster: { width: 64, height: 44, borderRadius: 6, overflow: "hidden" },
  state: { fontVariant: ["tabular-nums"] },
  // One width for every state, so a row keeps its shape when a video finishes.
  // As wide as the longest of its words, so a change of word moves nothing.
  remove: { minWidth: 88, minHeight: TOUCH, justifyContent: "center" },
  pressed: { opacity: 0.6 },
  stage: { backgroundColor: STAGE },
  close: { position: "absolute", left: space.small },
  failed: { position: "absolute", left: space.screen, right: space.screen, top: "50%", textAlign: "center", color: ON_STAGE },
});
