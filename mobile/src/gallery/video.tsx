import { useEvent } from "expo";
import { VideoView } from "expo-video";
import type { VideoPlayer } from "expo-video";
import { useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { GestureDetector, usePanGesture, useTapGesture, useCompetingGestures } from "react-native-gesture-handler";
import { formatDuration } from "@/lib/post-info";
import { PauseIcon, PlayIcon } from "../ui/icons";
import { StagePanel } from "../ui/stage";
import { ON_STAGE, TOUCH, type } from "../ui/theme";

export function VideoSurface({ player }: { player: VideoPlayer }) {
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <VideoView
        player={player}
        nativeControls={false}
        contentFit="contain"
        // A surface view ignores the zoom and swipe transforms on Android.
        surfaceType="textureView"
        style={styles.video}
      />
    </View>
  );
}

export function VideoControls({ player, duration }: { player: VideoPlayer; duration?: number }) {
  const { isPlaying } = useEvent(player, "playingChange", { isPlaying: player.playing });
  const time = useEvent(player, "timeUpdate", {
    currentTime: player.currentTime,
    currentLiveTimestamp: null,
    currentOffsetFromLive: null,
    bufferedPosition: 0,
  });
  const { status } = useEvent(player, "statusChange", { status: player.status });
  const [width, setWidth] = useState(0);
  const total = player.duration > 0 ? player.duration : (duration ?? 0);
  const fraction = total > 0 ? Math.min(1, time.currentTime / total) : 0;

  const lastSeek = useRef(0);
  function seek(x: number, force: boolean) {
    if (width <= 0 || total <= 0) return;
    // Every seek asks the PC for another part of the file, so dragging sends only a few a second.
    const now = Date.now();
    if (!force && now - lastSeek.current < 150) return;
    lastSeek.current = now;
    player.currentTime = Math.min(1, Math.max(0, x / width)) * total;
  }
  const drag = usePanGesture({
    runOnJS: true,
    minDistance: 2,
    onUpdate: (event) => seek(event.x, false),
    onDeactivate: (event) => seek(event.x, true),
  });
  const press = useTapGesture({
    runOnJS: true,
    onDeactivate: (event) => {
      if (!event.canceled) seek(event.x, true);
    },
  });
  const scrub = useCompetingGestures(drag, press);

  if (status === "error") return <Text style={[type.small, styles.error]}>This video couldn&apos;t be played.</Text>;

  return (
    <StagePanel style={styles.bar}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={isPlaying ? "Pause" : "Play"}
        style={styles.button}
        onPress={() => {
          if (isPlaying) {
            player.pause();
          } else {
            if (fraction >= 0.999) player.currentTime = 0;
            player.play();
          }
        }}
      >
        {isPlaying ? <PauseIcon color={ON_STAGE} /> : <PlayIcon color={ON_STAGE} />}
      </Pressable>
      <Text style={styles.time}>{formatDuration(time.currentTime)}</Text>
      <GestureDetector gesture={scrub}>
        <View
          accessibilityRole="adjustable"
          accessibilityLabel="Position in video"
          style={styles.track}
          onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        >
          <View style={styles.rail}>
            <View style={[styles.played, { width: `${fraction * 100}%` }]} />
          </View>
        </View>
      </GestureDetector>
      <Text style={styles.time}>{formatDuration(total)}</Text>
    </StagePanel>
  );
}

const styles = StyleSheet.create({
  video: { width: "100%", height: "100%" },
  bar: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: "rgba(14,14,14,0.75)", borderRadius: 14, paddingRight: 14 },
  button: { width: TOUCH, height: TOUCH, alignItems: "center", justifyContent: "center" },
  time: { color: ON_STAGE, fontSize: 13, fontVariant: ["tabular-nums"], minWidth: 36, textAlign: "center" },
  track: { flex: 1, height: TOUCH, justifyContent: "center" },
  rail: { height: 4, borderRadius: 2, backgroundColor: "rgba(252,252,252,0.3)", overflow: "hidden" },
  played: { height: 4, backgroundColor: ON_STAGE },
  error: { color: ON_STAGE, textAlign: "center", backgroundColor: "rgba(14,14,14,0.75)", borderRadius: 10, padding: 8 },
});
