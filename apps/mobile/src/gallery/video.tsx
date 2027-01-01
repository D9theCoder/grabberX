import { useEvent } from "expo";
import { VideoView } from "expo-video";
import type { VideoPlayer } from "expo-video";
import { useEffect, useRef, useState } from "react";
import type { ReactNode, Ref } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import type { ViewInstance, ViewStyle } from "react-native";
import { GestureDetector, useCompetingGestures, usePanGesture, useTapGesture } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import type { SharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { formatSpeed, PLAYBACK_SPEEDS, SKIP_SECONDS, SPEED_PRESETS, speedIndex } from "@grabberx/shared/gallery/video-player";
import { EXIT, FAST, QUICK } from "../ui/motion";
import { evenly } from "../core/expressive";
import { withAlpha } from "../core/material-color";
import { MaterialSegmented, Morph } from "../ui/material";
import { bufferedShare, clock, playedOut } from "../core/playback";
import type { Timeline } from "../state/use-pc-smooth";
import { ExpandIcon, MoreIcon, MutedIcon, PauseIcon, PlayIcon, ShrinkIcon, SkipIcon, SmoothIcon, VolumeIcon } from "../ui/icons";
import { Glass } from "../ui/glass";
import { useLook, useMaterialSchemes } from "../ui/look";
import { Slider } from "../ui/slider";
import { Text } from "../ui/text";
import { ON_STAGE, OnStage, space, STAGE, type } from "../ui/theme";
import { STAGE_TOUCH, StageButton, StageSign } from "./stage-button";
import { Loading } from "../ui/loading";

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

/** The bar's margin at the sides of the screen. */
const SIDE = 8;
/** Behind what lies over the picture itself. */
const PANEL = "rgba(14,14,14,0.85)";
const PRESSED = 40;
const SEEK_HEIGHT = STAGE_TOUCH;
const TIMES_DROP = 6;
const PADDING = 4;
/** The scrubber, the times that hang under its ends and the buttons, so the viewer can keep their place. */
export const VIDEO_CONTROLS_HEIGHT = SEEK_HEIGHT + TIMES_DROP + STAGE_TOUCH + PADDING;
/** From here on, as on a phone on its side, height is what is short and the times go beside the scrubber. */
const WIDE = 600;

/**
 * The player's bar: the scrubber over three clusters, with Play in the middle where either thumb reaches it. In Liquid
 * Glass each is a capsule of clear glass floating on its own: on a phone they lie over the video itself, which has to be seen through them.
 */
export function VideoControls({
  player,
  duration,
  muted,
  speed,
  smooth,
  onMuted,
  onSpeed,
  onSmooth,
  onSkip,
  full,
  onFullscreen,
  onMore,
  onPanel,
  timeline,
}: {
  player: VideoPlayer;
  duration?: number;
  /** For a stream from the PC, which the player can't move in or measure. */
  timeline: Timeline | null;
  muted: boolean;
  speed: number;
  /** Null where smooth motion can't run. */
  smooth: boolean | null;
  onMuted: (muted: boolean) => void;
  onSpeed: (speed: number) => void;
  onSmooth: () => void;
  onSkip: (direction: -1 | 1) => void;
  /** The video has the whole screen, and the last button gives it back. */
  full: boolean;
  onFullscreen: () => void;
  /** Opens the viewer's menu from this button. In full screen the header that has it is gone. */
  onMore: (button: ViewInstance | null) => void;
  /** The speeds are open, so in full screen the bar must not hide under the finger. */
  onPanel: (open: boolean) => void;
}) {
  const { isPlaying } = useEvent(player, "playingChange", { isPlaying: player.playing });
  const [speeds, setSpeeds] = useState(false);
  useEffect(() => {
    if (!speeds) return;
    onPanel(true);
    return () => onPanel(false);
  }, [speeds, onPanel]);
  const { glass } = useLook();
  const more = useRef<ViewInstance>(null);
  // Upright, full screen has no room for both, and the menu has smooth motion too.
  const roomy = useWindowDimensions().width >= WIDE;

  function toggle() {
    if (isPlaying) {
      player.pause();
      return;
    }
    const at = timeline ? (timeline.seeking ?? timeline.offset + player.currentTime) : player.currentTime;
    if (playedOut(at, lengthOf(player, timeline, duration), timeline !== null)) {
      if (timeline) timeline.seek(0, true);
      else player.currentTime = 0;
    }
    player.play();
  }

  return (
    <View style={styles.controls}>
      {speeds ? (
        <Speeds
          speed={speed}
          onChange={onSpeed}
          onChoose={(next) => {
            onSpeed(next);
            setSpeeds(false);
          }}
        />
      ) : null}
      <SeekRow player={player} duration={duration} timeline={timeline} onSkip={onSkip} />
      <View style={[styles.buttons, glass && styles.apart]}>
        <Cluster>
          <Button label="Playback speed" value={formatSpeed(speed)} pressed={speeds} onPress={() => setSpeeds((open) => !open)}>
            {(color) => (
              <Text maxFontSizeMultiplier={1.2} style={[styles.speed, { color }]}>
                {formatSpeed(speed)}
              </Text>
            )}
          </Button>
          <Button label={muted ? "Unmute" : "Mute"} onPress={() => onMuted(!muted)}>
            {(color) => (muted ? <MutedIcon color={color} /> : <VolumeIcon color={color} />)}
          </Button>
        </Cluster>
        <Cluster middle>
          <Button label={`Back ${SKIP_SECONDS} seconds`} onPress={() => onSkip(-1)}>
            {(color) => <SkipIcon direction="back" seconds={SKIP_SECONDS} color={color} size={26} />}
          </Button>
          <PlayButton playing={isPlaying} onPress={toggle} />
          <Button label={`Forward ${SKIP_SECONDS} seconds`} onPress={() => onSkip(1)}>
            {(color) => <SkipIcon direction="forward" seconds={SKIP_SECONDS} color={color} size={26} />}
          </Button>
        </Cluster>
        <Cluster end>
          {smooth === null || (full && !roomy) ? null : (
            <Button label="Smooth motion" pressed={smooth} onPress={onSmooth}>
              {(color) => <SmoothIcon color={color} />}
            </Button>
          )}
          {full ? (
            <Button ref={more} label="More options" onPress={() => onMore(more.current)}>
              {(color) => <MoreIcon color={color} strokeWidth={3} />}
            </Button>
          ) : null}
          <Button label={full ? "Exit fullscreen" : "Fullscreen"} onPress={onFullscreen}>
            {(color) => (full ? <ShrinkIcon color={color} size={22} /> : <ExpandIcon color={color} size={22} />)}
          </Button>
        </Cluster>
      </View>
    </View>
  );
}

const lengthOf = (player: VideoPlayer, timeline: Timeline | null, duration?: number) =>
  timeline ? timeline.length : player.duration > 0 ? player.duration : (duration ?? 0);

/** Buttons that belong together: in one capsule in Liquid Glass, side by side elsewhere. */
function Cluster({ middle, end, children }: { middle?: boolean; end?: boolean; children: ReactNode }) {
  const { glass } = useLook();
  return (
    <View style={[styles.cluster, !middle && styles.side, end && styles.end]}>
      {glass ? (
        <Glass clear control radius={STAGE_TOUCH / 2} style={styles.together}>
          {children}
        </Glass>
      ) : (
        <View style={styles.together}>{children}</View>
      )}
    </View>
  );
}

function Button({
  ref,
  label,
  value,
  pressed,
  onPress,
  children,
}: {
  ref?: Ref<ViewInstance>;
  label: string;
  value?: string;
  pressed?: boolean;
  onPress: () => void;
  children: (color: string) => ReactNode;
}) {
  const { glass, material } = useLook();
  const { primaryContainer, onPrimaryContainer } = useMaterialSchemes().dark;
  return (
    <StageButton
      ref={ref}
      flat={!glass}
      accessibilityLabel={label}
      accessibilityValue={value ? { text: value } : undefined}
      accessibilityState={pressed === undefined ? undefined : { selected: pressed }}
      onPress={onPress}
      style={styles.button}
    >
      {pressed && !material ? (
        <View style={styles.pressedPlace} pointerEvents="none">
          <View style={styles.pressed} />
        </View>
      ) : null}
      {pressed && material ? (
        <View style={styles.pressedPlace} pointerEvents="none">
          <View style={[styles.pressed, styles.toggled, { backgroundColor: primaryContainer }]} />
        </View>
      ) : null}
      {children(pressed && material ? onPrimaryContainer : ON_STAGE)}
    </StageButton>
  );
}

/** A larger glyph than the rest, and in Material the one filled button: wide, round while it stands still and squarer while the video plays. */
function PlayButton({ playing, onPress }: { playing: boolean; onPress: () => void }) {
  const { glass, material } = useLook();
  const { primary, onPrimary } = useMaterialSchemes().dark;
  const color = material ? onPrimary : ON_STAGE;
  if (material) {
    return (
      <Morph
        accessibilityRole="button"
        accessibilityLabel={playing ? "Pause" : "Play"}
        onPress={onPress}
        rest={evenly(playing ? 16 : STAGE_TOUCH / 2)}
        pressed={evenly(12)}
        fill={primary}
        ink={onPrimary}
        style={styles.widePlay}
      >
        {playing ? <PauseIcon color={color} size={30} strokeWidth={3.6} /> : <PlayIcon color={color} size={30} filled />}
      </Morph>
    );
  }
  return (
    <StageButton flat={!glass} filled={color} accessibilityLabel={playing ? "Pause" : "Play"} onPress={onPress} style={styles.play}>
      {playing ? <PauseIcon color={color} size={30} strokeWidth={3.6} /> : <PlayIcon color={color} size={30} filled />}
    </StageButton>
  );
}

/**
 * Apart from the buttons, as the player reports its time four times a second and only this has to follow it.
 */
function SeekRow({ player, duration, timeline, onSkip }: { player: VideoPlayer; duration?: number; timeline: Timeline | null; onSkip: (direction: -1 | 1) => void }) {
  const time = useEvent(player, "timeUpdate", {
    currentTime: player.currentTime,
    currentLiveTimestamp: null,
    currentOffsetFromLive: null,
    bufferedPosition: 0,
  });
  const { status } = useEvent(player, "statusChange", { status: player.status });
  const { glass } = useLook();
  // In Liquid Glass they share the scrubber's capsule, whatever the width.
  const beside = useWindowDimensions().width >= WIDE || glass;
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
  const total = lengthOf(player, timeline, duration);
  const stale = timeline !== null && since.time === time;
  const at = timeline ? (timeline.seeking ?? timeline.offset + (stale ? 0 : time.currentTime)) : time.currentTime;
  const fraction = total > 0 ? Math.min(1, at / total) : 0;
  const buffered = stale ? 0 : bufferedShare(time.bufferedPosition, timeline?.offset ?? 0, total);
  const lastSeek = useRef(0);
  const position = useSharedValue(fraction);
  const span = useSharedValue(0);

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

  // In the scrubber's place, so the buttons stay where they are and fullscreen can still be left.
  if (status === "error") {
    return (
      <View style={[styles.seek, styles.failed, beside && { height: SEEK_HEIGHT }]}>
        <Text style={[type.small, styles.error]}>This video couldn&apos;t be played.</Text>
      </View>
    );
  }

  const now = clock(dragged === null ? at : dragged * total);
  const length = clock(total);
  const spoken = `${now} of ${length}`;
  const elapsed = (
    <Text maxFontSizeMultiplier={1.2} style={styles.time}>
      {now}
    </Text>
  );
  const whole = (
    <Text maxFontSizeMultiplier={1.2} style={[styles.time, styles.faint]}>
      {length}
    </Text>
  );
  const row = (
    <>
      {/* As wide as the length is, so the scrubber doesn't move when the minutes get another digit. */}
      {beside ? <View style={{ minWidth: length.length * 8 }}>{elapsed}</View> : null}
      <View
        style={beside ? styles.fill : undefined}
        onLayout={(event) => {
          span.value = event.nativeEvent.layout.width;
        }}
      >
        {/* Under the glass slider's own track, which lets it through. */}
        {glass && buffered > 0 ? <View style={[styles.loaded, { width: `${buffered * 100}%` }]} /> : null}
        {glass ? (
          <Slider
            stage
            label="Seek"
            value={dragged ?? fraction}
            valueText={spoken}
            max={1}
            step={0}
            onChange={(to) => {
              position.value = to;
              seek(to, false);
            }}
            onDone={(to) => seek(to, true)}
          />
        ) : (
          <Scrubber value={dragged ?? fraction} valueText={spoken} buffered={buffered} position={position} span={span} onChange={seek} onStep={onSkip} />
        )}
        {dragged !== null && !settle ? <Readout text={now} position={position} span={span} /> : null}
      </View>
      {beside ? (
        whole
      ) : (
        <View style={styles.times} pointerEvents="none">
          {elapsed}
          {whole}
        </View>
      )}
    </>
  );
  const place = [styles.seek, beside && styles.beside];
  return glass ? (
    <Glass clear radius={STAGE_TOUCH / 2} style={[place, styles.seekCapsule]}>
      {row}
    </Glass>
  ) : (
    <View style={place}>{row}</View>
  );
}

const READOUT = 72;

/** Where the finger has got to, above the thumb, as the finger covers the thumb and the times are at the ends. */
function Readout({ text, position, span }: { text: string; position: SharedValue<number>; span: SharedValue<number> }) {
  const { material } = useLook();
  const { inverseSurface, inverseOnSurface } = useMaterialSchemes().dark;
  const over = useAnimatedStyle(() => ({
    transform: [{ translateX: Math.max(0, Math.min(span.value - READOUT, position.value * span.value - READOUT / 2)) }],
  }));
  return (
    <Animated.View
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      style={[styles.readout, over]}
    >
      <StageSign radius={16} ground={material ? inverseSurface : PANEL} style={styles.readoutSign}>
        <Text maxFontSizeMultiplier={1.2} style={[styles.readoutText, material && { color: inverseOnSurface }]}>
          {text}
        </Text>
      </StageSign>
    </Animated.View>
  );
}

/**
 * The PC's speed panel: every speed on a slider that snaps to each, and the common ones a press away. The slider leaves it
 * open, to go on trying; a press on one of the four is a choice made, and closes it.
 */
function Speeds({ speed, onChange, onChoose }: { speed: number; onChange: (speed: number) => void; onChoose: (speed: number) => void }) {
  const { glass, material } = useLook();
  return (
    <OnStage value>
      <View style={styles.speeds} pointerEvents="box-none">
        <SpeedPane>
          <View style={styles.speedNow}>
            <Text style={[type.label, styles.onStage]}>Speed</Text>
            <Text maxFontSizeMultiplier={1.2} style={styles.speed}>
              {formatSpeed(speed)}
            </Text>
          </View>
          <Slider
            stage
            label="Playback speed"
            value={speedIndex(speed)}
            valueText={formatSpeed(speed)}
            max={PLAYBACK_SPEEDS.length - 1}
            onChange={(index) => onChange(PLAYBACK_SPEEDS[index]!)}
          />
          {material ? (
            <View style={styles.connected}>
              <MaterialSegmented
                stretch
                label="Common speeds"
                value={String(speed)}
                options={SPEED_PRESETS.map((rate) => ({ value: String(rate), label: formatSpeed(rate) }))}
                onChange={(rate) => onChoose(Number(rate))}
              />
            </View>
          ) : (
            <View accessibilityRole="radiogroup" accessibilityLabel="Common speeds" style={styles.presets}>
              {SPEED_PRESETS.map((rate) => {
                const on = rate === speed;
                return (
                  <StageButton
                    key={rate}
                    flat
                    filled={ON_STAGE}
                    accessibilityRole="radio"
                    accessibilityLabel={formatSpeed(rate)}
                    accessibilityState={{ checked: on }}
                    onPress={() => onChoose(rate)}
                    style={[styles.preset, glass && styles.round, on && { backgroundColor: ON_STAGE }]}
                  >
                    <Text maxFontSizeMultiplier={1.2} style={[styles.speed, on && { color: STAGE }]}>
                      {formatSpeed(rate)}
                    </Text>
                  </StageButton>
                );
              })}
            </View>
          )}
        </SpeedPane>
      </View>
    </OnStage>
  );
}

function SpeedPane({ children }: { children: ReactNode }) {
  const { glass, material } = useLook();
  const { surfaceContainerHigh } = useMaterialSchemes().dark;
  if (glass) {
    return (
      <Glass clear radius={28} style={styles.speedPanel}>
        {children}
      </Glass>
    );
  }
  return <View style={[styles.speedPanel, styles.speedGround, material && [styles.round, { backgroundColor: surfaceContainerHigh }]]}>{children}</View>;
}

const KNOB = 16;
/** Material's handle, and the gap it keeps from the track on either side of it. */
const HANDLE = 4;
const HANDLE_GAP = 6;

/**
 * The track of Classic and Material. `done` is true when the finger lifts. While it is held the handle follows the
 * finger on the UI thread and ignores `value`, as the glass slider does, so a player catching up can't pull it back.
 */
function Scrubber({
  value,
  valueText,
  buffered,
  position: at,
  span,
  onChange,
  onStep,
}: {
  value: number;
  valueText: string;
  buffered: number;
  position: SharedValue<number>;
  /** The track's width, which its owner measures. */
  span: SharedValue<number>;
  onChange: (value: number, done: boolean) => void;
  /** A screen reader's way to move in the video. */
  onStep: (direction: -1 | 1) => void;
}) {
  const held = useSharedValue(false);
  const press = useSharedValue(0);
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
    onBegin: () => {
      press.value = withTiming(1, FAST);
    },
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
      press.value = withTiming(0, FAST);
    },
  });
  const tap = useTapGesture({
    onDeactivate: (event) => {
      const share = shareOf(event.x);
      if (event.canceled || share < 0) return;
      at.value = share;
      scheduleOnRN(send, share, true);
    },
  });
  const gesture = useCompetingGestures(drag, tap);
  const { material } = useLook();
  return (
    <GestureDetector gesture={gesture}>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Seek"
        accessibilityValue={{ text: valueText }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(event) => onStep(event.nativeEvent.actionName === "increment" ? 1 : -1)}
        style={styles.track}
      >
        {material ? <MaterialTrack at={at} span={span} press={press} buffered={buffered} /> : <ClassicTrack at={at} span={span} press={press} buffered={buffered} />}
      </View>
    </GestureDetector>
  );
}

interface TrackProps {
  at: SharedValue<number>;
  span: SharedValue<number>;
  press: SharedValue<number>;
  buffered: number;
}

/** Apple's: a thin track that thickens and a round knob that grows under the finger. */
function ClassicTrack({ at, span, press, buffered }: TrackProps) {
  const thicker = useAnimatedStyle(() => ({ transform: [{ scaleY: 1 + 0.75 * press.value }] }));
  const played = useAnimatedStyle(() => ({ width: at.value * span.value }));
  const knob = useAnimatedStyle(() => ({ transform: [{ translateX: at.value * span.value - KNOB / 2 }, { scale: 1 + 0.5 * press.value }] }));
  return (
    <>
      <Animated.View style={[styles.rail, thicker]}>
        <View style={[styles.part, { width: `${buffered * 100}%`, backgroundColor: "rgba(252,252,252,0.3)" }]} />
        <Animated.View style={[styles.part, { backgroundColor: ON_STAGE }, played]} />
      </Animated.View>
      <Animated.View style={[styles.knob, knob]} />
    </>
  );
}

/**
 * Material's: the played part in primary and the rest in the secondary container, a gap either side of an upright
 * handle that narrows while held, and a dot at the end. Its colors are the dark scheme's whatever the phone's theme.
 */
function MaterialTrack({ at, span, press, buffered }: TrackProps) {
  const dark = useMaterialSchemes().dark;
  const loaded = useSharedValue(buffered);
  useEffect(() => {
    loaded.value = buffered;
  }, [buffered, loaded]);
  const clear = HANDLE / 2 + HANDLE_GAP;
  const played = useAnimatedStyle(() => ({ width: Math.max(0, at.value * span.value - clear) }));
  const rest = useAnimatedStyle(() => ({ left: Math.min(span.value, at.value * span.value + clear) }));
  const ahead = useAnimatedStyle(() => ({ width: Math.max(0, (loaded.value - at.value) * span.value - clear) }));
  const handle = useAnimatedStyle(() => ({ transform: [{ translateX: at.value * span.value - HANDLE / 2 }, { scaleX: 1 - 0.5 * press.value }] }));
  return (
    <>
      <Animated.View style={[styles.materialPart, styles.materialPlayed, { backgroundColor: dark.primary }, played]} />
      <Animated.View style={[styles.materialPart, styles.materialRest, { backgroundColor: dark.secondaryContainer }, rest]}>
        <Animated.View style={[styles.materialAhead, { backgroundColor: withAlpha(dark.onSecondaryContainer, 0.35) }, ahead]} />
        <View style={[styles.stop, { backgroundColor: dark.primary }]} />
      </Animated.View>
      <Animated.View style={[styles.handle, { backgroundColor: dark.primary }, handle]} />
    </>
  );
}

/** A wait shorter than this is over before a spinner would mean anything. */
const BUFFERING_MS = 500;

/** Says that the picture stands still because more of the video is on its way. `seeking`: the PC is asked for it. */
export function Buffering({ player, seeking }: { player: VideoPlayer; seeking: boolean }) {
  const { status } = useEvent(player, "statusChange", { status: player.status });
  const { material } = useLook();
  const { primary } = useMaterialSchemes().dark;
  const [shown, setShown] = useState(false);
  const waiting = seeking || status === "loading";
  useEffect(() => {
    if (!waiting) {
      setShown(false);
      return;
    }
    const timer = setTimeout(() => setShown(true), BUFFERING_MS);
    return () => clearTimeout(timer);
  }, [waiting]);
  if (!shown) return null;
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.waiting]}>
      <StageSign radius={32} ground="rgba(14,14,14,0.5)" style={styles.spinner}>
        <Loading label="Loading" size="large" color={material ? primary : ON_STAGE} />
      </StageSign>
    </View>
  );
}

type Skip = { id: number; direction: -1 | 1; seconds: number };

/** The cue on the side a skip went to. It stays through a row of skips and only its number changes. */
export function SkipFlash({ flash }: { flash: Skip | null }) {
  return (
    <>
      <SkipSide sign="−" seconds={flash && flash.direction < 0 ? flash.seconds : null} place={styles.flashLeft} />
      <SkipSide sign="+" seconds={flash && flash.direction > 0 ? flash.seconds : null} place={styles.flashRight} />
    </>
  );
}

function SkipSide({ sign, seconds, place }: { sign: string; seconds: number | null; place: ViewStyle }) {
  const on = seconds !== null;
  // Kept while it fades out.
  const [last, setLast] = useState(seconds);
  if (on && seconds !== last) setLast(seconds);
  const shown = useSharedValue(0);
  useEffect(() => {
    shown.value = withTiming(on ? 1 : 0, on ? QUICK : EXIT);
  }, [on, shown]);
  const look = useAnimatedStyle(() => ({ opacity: shown.value, transform: [{ scale: 0.9 + 0.1 * shown.value }] }));
  if (last === null) return null;
  return (
    <View pointerEvents="none" style={[styles.flash, place]}>
      <Animated.View style={look} accessibilityElementsHidden={!on} importantForAccessibility={on ? "auto" : "no-hide-descendants"}>
        <StageSign radius={18} ground="rgba(14,14,14,0.7)" style={styles.flashPill}>
          <Text style={[type.label, styles.flashText]}>
            {sign}
            {last}s
          </Text>
        </StageSign>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  video: { width: "100%", height: "100%" },
  hidden: { opacity: 0 },
  controls: { paddingHorizontal: SIDE, paddingBottom: PADDING },
  seek: { height: SEEK_HEIGHT + TIMES_DROP, paddingHorizontal: space.small },
  beside: { height: SEEK_HEIGHT, flexDirection: "row", alignItems: "center", gap: space.medium },
  fill: { flex: 1 },
  failed: { justifyContent: "center" },
  error: { color: ON_STAGE, textAlign: "center" },
  times: { position: "absolute", left: space.small, right: space.small, bottom: 0, flexDirection: "row", justifyContent: "space-between" },
  time: { color: ON_STAGE, fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] },
  faint: { opacity: 0.8 },
  readout: {
    position: "absolute",
    left: 0,
    bottom: SEEK_HEIGHT,
    width: READOUT,
    height: 32,
  },
  readoutSign: { flex: 1, alignItems: "center", justifyContent: "center" },
  readoutText: { color: ON_STAGE, fontSize: 15, lineHeight: 20, fontWeight: "600", fontVariant: ["tabular-nums"] },
  buttons: { flexDirection: "row", alignItems: "center" },
  apart: { gap: space.small, marginTop: TIMES_DROP },
  cluster: { flexDirection: "row", flexShrink: 1 },
  // Both sides start from the same width, so Play is in the middle of the screen whatever they hold.
  side: { flexGrow: 1, flexBasis: 2 * STAGE_TOUCH },
  end: { justifyContent: "flex-end" },
  together: { flexDirection: "row", flexShrink: 1 },
  seekCapsule: { paddingHorizontal: 14 },
  loaded: { position: "absolute", left: 0, top: (SEEK_HEIGHT - 6) / 2, height: 6, borderRadius: 3, backgroundColor: "rgba(252,252,252,0.3)" },
  button: { flexShrink: 1, minWidth: PRESSED },
  play: { borderRadius: STAGE_TOUCH / 2 },
  widePlay: { width: 68, height: STAGE_TOUCH, alignItems: "center", justifyContent: "center" },
  toggled: { borderRadius: 12 },
  connected: { paddingBottom: space.small },
  pressedPlace: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  // A size of its own, as a button gives up width on a narrow screen and its fill must stay a circle.
  pressed: { width: PRESSED, height: PRESSED, borderRadius: PRESSED / 2, backgroundColor: "rgba(252,252,252,0.2)" },
  speed: { color: ON_STAGE, fontSize: 14, lineHeight: 20, fontWeight: "600", fontVariant: ["tabular-nums"] },
  speeds: { position: "absolute", left: SIDE, right: SIDE, bottom: "100%", marginBottom: space.small, alignItems: "center" },
  speedPanel: { width: "100%", maxWidth: 360, paddingHorizontal: space.screen, paddingTop: space.medium, paddingBottom: space.small },
  speedGround: { borderRadius: 14, backgroundColor: PANEL },
  speedNow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  onStage: { color: ON_STAGE },
  presets: { flexDirection: "row", gap: space.tight },
  preset: { flex: 1, width: "auto", borderRadius: 10 },
  round: { borderRadius: 28 },
  track: { height: SEEK_HEIGHT, justifyContent: "center" },
  rail: { height: 4, borderRadius: 2, backgroundColor: "rgba(252,252,252,0.3)", overflow: "hidden" },
  part: { position: "absolute", left: 0, height: 4 },
  knob: { position: "absolute", left: 0, width: KNOB, height: KNOB, borderRadius: KNOB / 2, backgroundColor: ON_STAGE },
  materialPart: { position: "absolute", height: 16, overflow: "hidden" },
  materialPlayed: { left: 0, borderTopLeftRadius: 8, borderBottomLeftRadius: 8, borderTopRightRadius: 2, borderBottomRightRadius: 2 },
  materialRest: { right: 0, borderTopLeftRadius: 2, borderBottomLeftRadius: 2, borderTopRightRadius: 8, borderBottomRightRadius: 8 },
  materialAhead: { position: "absolute", left: 0, height: 16 },
  stop: { position: "absolute", right: 6, top: 6, width: 4, height: 4, borderRadius: 2 },
  handle: { position: "absolute", left: 0, width: HANDLE, height: 36, borderRadius: HANDLE / 2 },
  waiting: { alignItems: "center", justifyContent: "center" },
  spinner: { width: 64, height: 64, alignItems: "center", justifyContent: "center" },
  flash: { position: "absolute", top: 0, bottom: 0, width: "33%", alignItems: "center", justifyContent: "center" },
  flashLeft: { left: 0 },
  flashRight: { right: 0 },
  flashPill: { height: 36, justifyContent: "center", paddingHorizontal: 16 },
  flashText: { color: ON_STAGE, fontVariant: ["tabular-nums"] },
});
