import { useEvent } from "expo";
import { VideoView } from "expo-video";
import type { VideoPlayer } from "expo-video";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { GestureDetector, useCompetingGestures, usePanGesture, useTapGesture } from "react-native-gesture-handler";
import Animated, { Keyframe, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { formatSpeed, PLAYBACK_SPEEDS, SKIP_SECONDS, speedIndex } from "@grabberx/shared/gallery/video-player";
import { formatDuration } from "@grabberx/shared/lib/post-info";
import type { Timeline } from "../state/use-pc-smooth";
import { ExpandIcon, MutedIcon, PauseIcon, PlayIcon, ShrinkIcon, SkipIcon, VolumeIcon } from "../ui/icons";
import { useLook, useMaterialSchemes } from "../ui/look";
import { PressScale } from "../ui/motion";
import { Slider as GlassSlider } from "../ui/slider";
import { Text } from "../ui/text";
import { ON_STAGE, TOUCH, type } from "../ui/theme";

export function VideoSurface({ player }: { player: VideoPlayer }) {
  // Keeps the poster underneath showing until the first frame is painted, so buffering never shows black.
  const [readyPlayer, setReadyPlayer] = useState<VideoPlayer | null>(null);
  const { isPlaying } = useEvent(player, "playingChange", { isPlaying: player.playing });
  const ready = readyPlayer === player || (isPlaying && player.currentTime > 0);
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <VideoView
        player={player}
        onFirstFrameRender={() => setReadyPlayer(player)}
        nativeControls={false}
        contentFit="contain"
        // A surface view ignores the zoom and swipe transforms on Android.
        surfaceType="textureView"
        style={[styles.video, !ready && styles.hidden]}
      />
    </View>
  );
}

/** The top border, the seek row and the buttons with their padding, so the viewer can keep their place. */
export const VIDEO_CONTROLS_HEIGHT = StyleSheet.hairlineWidth + 8 + 28 + TOUCH + 4;

export function VideoControls({
  player,
  duration,
  muted,
  speed,
  onMuted,
  onSpeed,
  onSkip,
  full,
  onFullscreen,
  timeline,
}: {
  player: VideoPlayer;
  duration?: number;
  /** For a stream from the PC, which the player can't move in or measure. */
  timeline: Timeline | null;
  muted: boolean;
  speed: number;
  onMuted: (muted: boolean) => void;
  onSpeed: (speed: number) => void;
  onSkip: (direction: -1 | 1) => void;
  /** The video has the whole screen, and the last button gives it back. */
  full: boolean;
  onFullscreen: () => void;
}) {
  const { isPlaying } = useEvent(player, "playingChange", { isPlaying: player.playing });
  const time = useEvent(player, "timeUpdate", {
    currentTime: player.currentTime,
    currentLiveTimestamp: null,
    currentOffsetFromLive: null,
    bufferedPosition: 0,
  });
  const { status } = useEvent(player, "statusChange", { status: player.status });
  const glass = useLook().glass;
  const [speeds, setSpeeds] = useState(false);
  // A time reported before this stream began says nothing about it.
  const [since, setSince] = useState({ offset: -1, time });
  if (timeline && since.offset !== timeline.offset) setSince({ offset: timeline.offset, time });
  const [dragged, setDragged] = useState<number | null>(null);
  // After a seek the bar stays where the finger let go until the player reports a time from after it.
  const [settle, setSettle] = useState<typeof time | null>(null);
  if (settle && settle !== time) {
    setSettle(null);
    setDragged(null);
  }
  const total = timeline ? timeline.length : player.duration > 0 ? player.duration : (duration ?? 0);
  const at = timeline ? (timeline.seeking ?? timeline.offset + (since.time === time ? 0 : time.currentTime)) : time.currentTime;
  const fraction = total > 0 ? Math.min(1, at / total) : 0;
  const lastSeek = useRef(0);

  function seek(to: number, done: boolean) {
    if (total <= 0) return;
    // The PC starts a new stream for every move in one, so it is asked only where the finger lifts.
    if (timeline) {
      setDragged(done ? null : to);
      if (done) timeline.seek(to * total);
      return;
    }
    // The bar follows the finger, not the player, which reports its time only a few times a second.
    setDragged(to);
    setSettle(done ? time : null);
    // Every seek asks the PC for another part of the file, so dragging sends only a few a second.
    const now = Date.now();
    if (!done && now - lastSeek.current < 150) return;
    lastSeek.current = now;
    player.currentTime = to * total;
  }

  if (status === "error") return <Text style={[type.small, styles.error]}>This video couldn&apos;t be played.</Text>;

  const now = formatDuration(dragged === null ? at : dragged * total) || "0:00";
  const length = formatDuration(total) || "0:00";
  return (
    <View style={styles.controls}>
      <View style={styles.seek}>
        <Text style={[styles.time, styles.right]}>{now}</Text>
        {glass ? (
          <View style={styles.track}>
            <GlassSlider stage label="Seek" value={dragged ?? fraction} max={1} step={0} onChange={(to) => seek(to, false)} onDone={(to) => seek(to, true)} />
          </View>
        ) : (
          <Slider label="Seek" value={dragged ?? fraction} onChange={seek} />
        )}
        <Text style={[styles.time, styles.faint]}>{length}</Text>
      </View>
      <View style={styles.buttons}>
        <Button
          label={isPlaying ? "Pause" : "Play"}
          onPress={() => {
            if (isPlaying) {
              player.pause();
              return;
            }
            // A stream ends on its last frame, a little short of the length.
            if (fraction >= 0.999 || (timeline && at >= total - 0.25)) {
              if (timeline) timeline.seek(0, true);
              else player.currentTime = 0;
            }
            player.play();
          }}
        >
          {isPlaying ? <PauseIcon color={ON_STAGE} size={22} /> : <PlayIcon color={ON_STAGE} size={22} />}
        </Button>
        <Button label={`Back ${SKIP_SECONDS} seconds`} onPress={() => onSkip(-1)}>
          <SkipIcon direction="back" seconds={SKIP_SECONDS} color={ON_STAGE} size={22} />
        </Button>
        <Button label={`Forward ${SKIP_SECONDS} seconds`} onPress={() => onSkip(1)}>
          <SkipIcon direction="forward" seconds={SKIP_SECONDS} color={ON_STAGE} size={22} />
        </Button>
        <View style={styles.fill} />
        <Button label={muted ? "Unmute" : "Mute"} onPress={() => onMuted(!muted)}>
          {muted ? <MutedIcon color={ON_STAGE} size={22} /> : <VolumeIcon color={ON_STAGE} size={22} />}
        </Button>
        <Button label="Playback speed" pressed={speeds} onPress={() => setSpeeds((open) => !open)}>
          <Text style={styles.speed}>{formatSpeed(speed)}</Text>
        </Button>
        {speeds ? (
          <View style={styles.speeds}>
            <Slider
              label="Playback speed"
              value={speedIndex(speed) / (PLAYBACK_SPEEDS.length - 1)}
              onChange={(value) => onSpeed(PLAYBACK_SPEEDS[Math.round(value * (PLAYBACK_SPEEDS.length - 1))]!)}
            />
          </View>
        ) : null}
        <Button label={full ? "Exit fullscreen" : "Fullscreen"} onPress={onFullscreen}>
          {full ? <ShrinkIcon color={ON_STAGE} size={22} /> : <ExpandIcon color={ON_STAGE} size={22} />}
        </Button>
      </View>
    </View>
  );
}

function Button({ label, pressed, onPress, children }: { label: string; pressed?: boolean; onPress: () => void; children: ReactNode }) {
  return (
    <PressScale
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: pressed }}
      to={0.9}
      onPress={onPress}
      style={[styles.button, pressed && styles.pressed]}
    >
      {children}
    </PressScale>
  );
}

/**
 * A thin track with a round handle. `done` is true when the finger lifts. While it is held the handle follows the
 * finger on the UI thread and ignores `value`, as the glass slider does, so a player catching up can't pull it back.
 */
function Slider({ label, value, onChange }: { label: string; value: number; onChange: (value: number, done: boolean) => void }) {
  const at = useSharedValue(value);
  const span = useSharedValue(0);
  const held = useSharedValue(false);
  // The gestures keep what they saw when they were set up, so the handler reaches them through this ref.
  const latest = useRef(onChange);
  latest.current = onChange;
  const send = (share: number, done: boolean) => latest.current(share, done);
  useEffect(() => {
    if (!held.value) at.value = value;
  }, [value, at, held]);
  const shareOf = (x: number) => {
    "worklet";
    return span.value > 0 ? Math.min(1, Math.max(0, x / span.value)) : -1;
  };
  const drag = usePanGesture({
    minDistance: 2,
    onActivate: () => {
      held.value = true;
    },
    onUpdate: (event) => {
      const share = shareOf(event.x);
      if (share < 0) return;
      at.value = share;
      scheduleOnRN(send, share, false);
    },
    onDeactivate: (event) => {
      const share = shareOf(event.x);
      if (share < 0) return;
      at.value = share;
      scheduleOnRN(send, share, true);
    },
    onFinalize: () => {
      held.value = false;
    },
  });
  const press = useTapGesture({
    onDeactivate: (event) => {
      const share = shareOf(event.x);
      if (event.canceled || share < 0) return;
      at.value = share;
      scheduleOnRN(send, share, true);
    },
  });
  const gesture = useCompetingGestures(drag, press);
  const played = useAnimatedStyle(() => ({ width: at.value * span.value }));
  const knob = useAnimatedStyle(() => ({ transform: [{ translateX: at.value * span.value - 7 }] }));
  // Material's slider over a video: the played part in primary, the rest in the secondary container, from the dark
  // scheme whatever the phone's theme.
  const { material } = useLook();
  const dark = useMaterialSchemes().dark;
  return (
    <GestureDetector gesture={gesture}>
      <View
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        style={styles.track}
        onLayout={(event) => {
          span.value = event.nativeEvent.layout.width;
        }}
      >
        <View style={[styles.rail, material && { backgroundColor: dark.secondaryContainer }]}>
          <Animated.View style={[styles.played, material && { backgroundColor: dark.primary }, played]} />
        </View>
        <Animated.View style={[styles.knob, material && { backgroundColor: dark.primary }, knob]} />
      </View>
    </GestureDetector>
  );
}

const flashIn = new Keyframe({
  0: { opacity: 0, transform: [{ scale: 0.6 }] },
  100: { opacity: 1, transform: [{ scale: 1 }] },
}).duration(180);

/** The cue shown on the side a skip went to. `id` changes with every skip, so it pops again. */
export function SkipFlash({ flash }: { flash: { id: number; direction: -1 | 1; seconds: number } | null }) {
  if (!flash) return null;
  return (
    <View pointerEvents="none" style={[styles.flash, flash.direction < 0 ? styles.flashLeft : styles.flashRight]}>
      <Animated.View key={flash.id} entering={flashIn} style={styles.flashPill}>
        <Text style={[type.label, styles.flashText]}>
          {flash.direction < 0 ? "−" : "+"}
          {flash.seconds}s
        </Text>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  video: { width: "100%", height: "100%" },
  hidden: { opacity: 0 },
  controls: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: "rgba(252,252,252,0.2)", paddingHorizontal: 12, paddingTop: 8, paddingBottom: 4 },
  seek: { flexDirection: "row", alignItems: "center", gap: 12 },
  time: { color: ON_STAGE, fontSize: 13, fontVariant: ["tabular-nums"], width: 40 },
  right: { textAlign: "right" },
  faint: { opacity: 0.8 },
  buttons: { flexDirection: "row", alignItems: "center" },
  button: { minWidth: TOUCH, height: TOUCH, alignItems: "center", justifyContent: "center", borderRadius: 10 },
  pressed: { backgroundColor: "rgba(252,252,252,0.15)" },
  speed: { color: ON_STAGE, fontSize: 13, fontVariant: ["tabular-nums"] },
  speeds: { width: 96, flexDirection: "row", marginRight: 4 },
  fill: { flex: 1 },
  track: { flex: 1, height: 28, justifyContent: "center" },
  rail: { height: 4, borderRadius: 2, backgroundColor: "rgba(252,252,252,0.3)", overflow: "hidden" },
  played: { height: 4, backgroundColor: ON_STAGE },
  knob: { position: "absolute", left: 0, width: 14, height: 14, borderRadius: 7, backgroundColor: ON_STAGE },
  error: { color: ON_STAGE, textAlign: "center", padding: 8 },
  flash: { position: "absolute", top: 0, bottom: 0, width: "33%", alignItems: "center", justifyContent: "center" },
  flashLeft: { left: 0 },
  flashRight: { right: 0 },
  flashPill: { backgroundColor: "rgba(14,14,14,0.7)", borderRadius: 999, paddingHorizontal: 16, paddingVertical: 8 },
  flashText: { color: ON_STAGE },
});
