/** One of the PC's smoothed videos over the whole screen, with the same controls and gestures as the viewer's videos. */
import { useEvent } from "expo";
import { LinearGradient } from "expo-linear-gradient";
import { setStatusBarStyle } from "expo-status-bar";
import { useVideoPlayer } from "expo-video";
import { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import type { ViewInstance } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DEFAULT_SPEED, SKIP_SECONDS } from "@grabberx/shared/gallery/video-player";
import type { SmoothItem } from "@grabberx/shared/lib/smooth-cache";
import type { Session } from "../core/api";
import { smoothedRows } from "../gallery/cache-smoothed";
import { StageNote, StageRound, StageTitle } from "../gallery/stage-button";
import { useFullscreen } from "../gallery/use-fullscreen";
import { useViewerGestures } from "../gallery/use-viewer-gestures";
import { Buffering, SkipFlash, VIDEO_CONTROLS_HEIGHT, VideoControls, VideoSurface } from "../gallery/video";
import { bufferFor, savedCopyClip } from "../state/media-ready";
import { useCopyState, useKeepPlayed } from "../state/smooth-copies";
import { useCoversApp } from "../state/viewing";
import { MenuAnchor, rememberAnchor, useAnchorBody } from "../ui/anchor";
import type { Message } from "../ui/bars";
import { HoldMenu } from "../ui/controls";
import { Backdrop } from "../ui/glass";
import { ArrowBackIcon, BackIcon, MoreIcon } from "../ui/icons";
import { useLook } from "../ui/look";
import { LoopIcon } from "../ui/menu-icons";
import { EASE_OUT } from "../ui/motion";
import { afterClosing, Menu, SheetHeading, SheetRow } from "../ui/overlays";
import { Portal, useBackLayer } from "../ui/portal";
import { Text } from "../ui/text";
import { ON_STAGE, space, STAGE, type } from "../ui/theme";

const OVER_VIDEO = "rgba(0,0,0,0.6)";
const BARS = { duration: 200, easing: EASE_OUT };
/** How long the controls stay over a playing video in full screen. */
const BARS_MS = 3000;
const nothing = () => {};

export function SmoothedPlayer({
  session,
  item,
  muted,
  message,
  saving,
  onMuted,
  onCache,
  onSave,
  onClose,
}: {
  session: Session;
  item: SmoothItem;
  muted: boolean;
  /** How the last action went. The screen that says it is under this one. */
  message: Message | null;
  saving: boolean;
  onMuted: (muted: boolean) => void;
  onCache: () => void;
  onSave: () => void;
  onClose: () => void;
}) {
  useCoversApp();
  const insets = useSafeAreaInsets();
  const screen = useWindowDimensions();
  const [stage, setStage] = useState({ width: screen.width, height: screen.height });
  const { glass, material, solid } = useLook();
  const cacheState = useCopyState(item.id);
  useKeepPlayed(session, item);
  const [full, setFull] = useState(false);
  const [bars, setBars] = useState(true);
  // Goes up with every touch of the controls, which keeps them up a while longer.
  const [touched, setTouched] = useState(0);
  const [loop, setLoop] = useState(false);
  const [speed, setSpeed] = useState<number>(DEFAULT_SPEED);
  const [menu, setMenu] = useState(false);
  const [speeds, setSpeeds] = useState(false);
  const [flash, setFlash] = useState<{ id: number; direction: -1 | 1; seconds: number } | null>(null);
  const more = useAnchorBody();

  const source = useMemo(() => savedCopyClip(session, item.id), [session, item.id]);
  // Not from the viewer's pool: those players may carry the phone's own smooth motion, and this video has its frames.
  const player = useVideoPlayer(source, (made) => {
    bufferFor(made, source);
    made.preservesPitch = true;
    made.timeUpdateEventInterval = 0.25;
    made.play();
  });
  useEffect(() => {
    player.muted = muted;
    player.loop = loop;
    player.playbackRate = speed;
  }, [player, muted, loop, speed]);
  const { status } = useEvent(player, "statusChange", { status: player.status });
  const { videoTrack } = useEvent(player, "videoTrackChange", { videoTrack: player.videoTrack });
  const size = videoTrack?.size;
  useFullscreen(full, size ? size.width > size.height : false);

  useEffect(() => {
    setStatusBarStyle("light");
    return () => setStatusBarStyle("auto");
  }, []);

  function leaveFull() {
    setFull(false);
    setBars(true);
  }
  useBackLayer(true, () => (full ? leaveFull() : onClose()));

  useEffect(() => {
    if (!bars || menu || speeds) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = () => {
      clearTimeout(timer);
      if (!player.playing) return;
      timer = setTimeout(() => {
        if (player.playing) setBars(false);
      }, BARS_MS);
    };
    wait();
    const started = player.addListener("playingChange", wait);
    return () => {
      clearTimeout(timer);
      started.remove();
    };
  }, [bars, menu, speeds, touched, player]);

  const shown = useSharedValue(1);
  useEffect(() => {
    shown.value = withTiming(bars ? 1 : 0, BARS);
  }, [bars, shown]);
  const barStyle = useAnimatedStyle(() => ({ opacity: shown.value }));

  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(null), 600);
    return () => clearTimeout(timer);
  }, [flash]);

  const toggle = () => (player.playing ? player.pause() : player.play());
  const onTap = () => {
    setBars((on) => !on);
    setTouched((count) => count + 1);
  };
  function skip(direction: -1 | 1) {
    player.seekBy(direction * SKIP_SECONDS);
    setFlash((previous) => {
      const again = previous && previous.direction === direction && Date.now() - previous.id < 800;
      return { id: Date.now(), direction, seconds: (again ? previous.seconds : 0) + SKIP_SECONDS };
    });
  }

  // The viewer's own gestures with a single page, so a pinch and a drag move this video as they move one there.
  const motion = useViewerGestures({
    count: 1,
    startIndex: 0,
    size: stage,
    aspect: size && size.height > 0 ? size.width / size.height : stage.width / stage.height,
    video: true,
    onIndex: nothing,
    onTap,
    onSkip: skip,
    onToggle: toggle,
    onDismiss: () => motion.restore(),
    onSwipeUp: nothing,
    onZoomSettled: nothing,
  });
  const { x, y, scale } = motion;
  const zoomStyle = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }] }));
  // Full screen can turn the screen, so a zoom from before would be aimed at the wrong place.
  const wasFull = useRef(full);
  useEffect(() => {
    if (wasFull.current === full) return;
    wasFull.current = full;
    motion.unzoom();
  }, [full]);

  const menuUsed = useRef(false);
  if (menu) menuUsed.current = true;
  function openMenu(button?: ViewInstance | null) {
    if (button) rememberAnchor(button);
    else rememberAnchor(null, more);
    setMenu(true);
  }
  const choose = afterClosing(() => setMenu(false));
  const name = item.path.slice(item.path.lastIndexOf("/") + 1);

  const note = message?.text ?? (status === "error" ? "This video couldn't be played. Check that your PC can be reached, or that this phone can play a video this large." : null);
  // In Liquid Glass the video has the whole screen and the controls lie over it: their glass shows only what is in the backdrop.
  const stageView = (
    <View
      style={[glass ? StyleSheet.absoluteFill : styles.fill, styles.clip]}
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        setStage((current) => (current.width === width && current.height === height ? current : { width, height }));
      }}
    >
      <GestureDetector gesture={motion.gesture}>
        <View collapsable={false} style={StyleSheet.absoluteFill}>
          <Animated.View style={[StyleSheet.absoluteFill, zoomStyle]}>
            <VideoSurface player={player} />
          </Animated.View>
        </View>
      </GestureDetector>
    </View>
  );

  return (
    <Portal>
      <View accessibilityViewIsModal style={StyleSheet.absoluteFill}>
        <Backdrop active={glass && !solid} style={StyleSheet.absoluteFill}>
          <View style={[StyleSheet.absoluteFill, styles.stage]} />
          {glass ? stageView : null}
        </Backdrop>
        <View style={styles.fill} pointerEvents="box-none">
          <Animated.View
            style={[styles.header, glass && styles.overVideoClear, { paddingTop: insets.top }, full && styles.gone, barStyle]}
            pointerEvents={bars ? "auto" : "none"}
            onTouchStart={() => setTouched((count) => count + 1)}
          >
            <StageRound label="Close" onPress={onClose}>
              {material ? <ArrowBackIcon color={ON_STAGE} /> : <BackIcon color={ON_STAGE} />}
            </StageRound>
            <View style={[styles.titles, material && styles.titlesAtStart]}>
              <StageTitle>
                <Text numberOfLines={1} style={[type.body, styles.title]}>
                  {item.account}, {name}
                </Text>
                <Text numberOfLines={1} style={[type.small, styles.sub]}>
                  {item.madeWith}
                </Text>
              </StageTitle>
            </View>
            <MenuAnchor body={more}>
              <HoldMenu onOpen={() => openMenu()}>
                <StageRound label="More options" onPress={() => openMenu()}>
                  <MoreIcon color={ON_STAGE} strokeWidth={3} />
                </StageRound>
              </HoldMenu>
            </MenuAnchor>
          </Animated.View>

          <View style={styles.fill} pointerEvents="box-none">
            {glass ? null : stageView}
            <View style={StyleSheet.absoluteFill} pointerEvents="none">
              <Buffering player={player} seeking={false} />
              <SkipFlash flash={flash} />
            </View>
            {note ? (
              <StageNote touchable={false} style={{ bottom: full ? VIDEO_CONTROLS_HEIGHT + insets.bottom + 8 : 8 }}>
                <Text accessibilityRole="alert" style={[type.small, styles.messageText]}>
                  {note}
                </Text>
              </StageNote>
            ) : null}
          </View>

          <Animated.View
            style={[
              full ? [styles.overVideo, glass && styles.overVideoClear, { paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }] : [glass && styles.overVideoClear, { paddingBottom: Math.max(space.medium, insets.bottom) }],
              barStyle,
            ]}
            pointerEvents={bars ? "auto" : "none"}
            onTouchStart={() => setTouched((count) => count + 1)}
          >
            {full && !glass ? (
              <View style={styles.fade} pointerEvents="none">
                <LinearGradient colors={["rgba(0,0,0,0)", OVER_VIDEO]} style={styles.fill} />
              </View>
            ) : null}
            <VideoControls
              player={player}
              timeline={null}
              muted={muted}
              speed={speed}
              smooth={null}
              onMuted={onMuted}
              onSpeed={setSpeed}
              onSmooth={() => {}}
              onSkip={skip}
              full={full}
              onMore={openMenu}
              onPanel={setSpeeds}
              onFullscreen={() => {
                if (full) return leaveFull();
                setBars(true);
                setFull(true);
              }}
            />
          </Animated.View>
        </View>
        {menuUsed.current ? (
          <Menu onStage open={menu} onClose={() => setMenu(false)}>
            <SheetRow label="Loop" icon={LoopIcon} checked={loop} onPress={choose(() => setLoop((on) => !on))} />
            <SheetHeading>Smoothed video</SheetHeading>
            {smoothedRows({ state: cacheState, busy: saving, onCache: choose(onCache), onSave: choose(onSave) })}
          </Menu>
        ) : null}
      </View>
    </Portal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  clip: { overflow: "hidden" },
  gone: { display: "none" },
  stage: { backgroundColor: STAGE },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: 4, minHeight: 56 },
  titles: { flex: 1, alignItems: "center" },
  titlesAtStart: { alignItems: "flex-start", paddingHorizontal: 8 },
  title: { color: ON_STAGE, fontWeight: "600", lineHeight: 18 },
  sub: { color: ON_STAGE, opacity: 0.7 },
  messageText: { color: ON_STAGE, textAlign: "center" },
  overVideo: { position: "absolute", left: 0, right: 0, bottom: 0, backgroundColor: OVER_VIDEO },
  // A trace of color, as a bar with none would let touches between its buttons through to the video's gestures.
  overVideoClear: { backgroundColor: "rgba(0,0,0,0.01)" },
  fade: { position: "absolute", left: 0, right: 0, bottom: "100%", height: 64 },
});
