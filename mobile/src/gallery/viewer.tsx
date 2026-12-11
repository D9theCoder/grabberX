/**
 * One file over the whole screen, as the PC's phone view draws it: swipe sideways for the next file, up for
 * details, down to close. A tap hides the bars on a photo and plays or pauses a video. It opens out of its tile
 * and flies back into it.
 */
import { Image } from "expo-image";
import type { ImageSource } from "expo-image";
import { setStatusBarStyle } from "expo-status-bar";
import { useVideoPlayer } from "expo-video";
import type { VideoPlayer, VideoView } from "expo-video";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, Ref } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import type { ViewInstance } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Animated, { FadeIn, useAnimatedStyle, useSharedValue, withDelay, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ViewerFile } from "@/components/gallery/sections";
import { DEFAULT_SPEED, SKIP_SECONDS } from "@/components/gallery/video-player";
import { containRect } from "@/lib/motion-core";
import type { Rect } from "@/lib/motion-core";
import type { OfflineIndexFile } from "@/lib/offline";
import { originalSource } from "../core/api";
import type { Session } from "../core/api";
import type { AccountView } from "../core/library";
import { useLibrary } from "../state/library-context";
import { rememberAnchor } from "../ui/anchor";
import { fly, holdAway } from "../ui/flight";
import type { Flight } from "../ui/flight";
import { Backdrop, Glass } from "../ui/glass";
import { BackIcon, InfoIcon, MoreIcon, SaveIcon, ShareIcon, StarIcon, TrashIcon } from "../ui/icons";
import { useLook } from "../ui/look";
import { Menu } from "../ui/menu";
import { BASE, EASE_OUT, FAST, Pop, PressScale } from "../ui/motion";
import { useBackLayer } from "../ui/portal";
import { Sheet, SheetHeading, SheetRow } from "../ui/sheet";
import { Text } from "../ui/text";
import { ON_STAGE, STAGE, TOUCH, type } from "../ui/theme";
import { Filmstrip, FILMSTRIP_HEIGHT } from "./filmstrip";
import { thumbOf } from "./thumb";
import type { FileActions } from "./use-file-actions";
import { DISMISS_SHRINK, useViewerGestures } from "./use-viewer-gestures";
import type { ViewerMotion } from "./use-viewer-gestures";
import { SkipFlash, VIDEO_CONTROLS_HEIGHT, VideoControls, VideoSurface } from "./video";
import { viewerTitle, ViewerDetails } from "./viewer-info";

/** The black between two pages while swiping. */
const PAGE_GAP = 16;
const BARS = { duration: 200, easing: EASE_OUT };
/** Zoomed past this, the screen-sized picture starts to look soft. */
const SHARP_AT = 1.8;

export interface HeroSpot {
  /** Where the tile is, in the window. */
  rect: Rect;
  /** The picture that tile shows. */
  key: string;
}

export interface ViewerHero {
  /**
   * Where the file's tile is on screen, at once, from what the grid already knows. Null when no tile of it is in
   * sight, undefined while the grid hasn't been measured and only `find` can tell.
   */
  findSync: (fileId: string) => HeroSpot | null | undefined;
  /** The same after measuring, scrolling the tile into view first when `reveal`. */
  find: (fileId: string, reveal: boolean) => Promise<HeroSpot | null>;
}

export function Viewer({
  view,
  startIndex,
  actions,
  hero,
  entrance = true,
  onClose,
  onDeleted,
}: {
  view: AccountView;
  startIndex: number;
  actions: FileActions;
  hero?: ViewerHero;
  /** False when the viewer is redrawn in place, as after a delete. */
  entrance?: boolean;
  onClose: () => void;
  /** Without it the viewer has no Delete, as in Favorites. */
  onDeleted?: (index: number, ids: Set<string>) => void;
}) {
  const { session, problem, connection, sync, listing, refresh, prefs, setVideoPrefs } = useLibrary();
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { glass, solid } = useLook();
  const [size, setSize] = useState({ width: window.width, height: window.height });
  const [index, setIndex] = useState(startIndex);
  const [bars, setBars] = useState(true);
  const [details, setDetails] = useState(false);
  const [sheetHeight, setSheetHeight] = useState(0);
  const [toolbarHeight, setToolbarHeight] = useState(0);
  const [menu, setMenu] = useState(false);
  const [loop, setLoop] = useState(false);
  const [speed, setSpeed] = useState<number>(DEFAULT_SPEED);
  const [scrubbing, setScrubbing] = useState(false);
  // Zoomed in far enough to be worth decoding every pixel.
  const [sharp, setSharp] = useState(false);
  const [flash, setFlash] = useState<{ id: number; direction: -1 | 1; seconds: number } | null>(null);
  // While the picture is in flight, the pages hold back their own copy of it.
  const [phase, setPhase] = useState<"opening" | "open" | "closing">(entrance ? "opening" : "open");
  // Width over height learned from loaded pictures, for files the PC's listing has no size for.
  const [measured, setMeasured] = useState<Record<string, number>>({});
  // Pictures that arrived in full, from the PC, the phone's cache or a saved copy.
  const [loaded, setLoaded] = useState<ReadonlySet<string>>(new Set());
  const [clip, setClip] = useState<{ uri: string; player: VideoPlayer } | null>(null);
  const video = useRef<VideoView>(null);
  const more = useRef<ViewInstance>(null);
  const stageBox = useRef<Rect | null>(null);
  const entered = useRef(false);
  // Whether it has finished opening. Until then only what the flight needs is mounted.
  const opened = useRef(!entrance);
  const leaving = useRef(false);
  const mounted = useRef(true);
  const enterFlight = useRef<Flight | null>(null);
  const closeFlight = useRef<Flight | null>(null);
  const fading = useRef<ReturnType<typeof setTimeout> | null>(null);
  const releaseAway = useRef<(() => void) | null>(null);
  // The sheet and the menu are mounted the first time they are asked for.
  const detailsUsed = useRef(false);
  if (details) detailsUsed.current = true;
  const menuUsed = useRef(false);
  if (menu) menuUsed.current = true;

  const file = view.files[index]!;
  const data = view.source.get(file.id)!;
  const isVideo = data.kind === "video";
  const known = data.width && data.height ? data.width / data.height : measured[file.id];

  // The backdrop's strength, and the bars', as the viewer comes and goes.
  const shown = useSharedValue(entrance ? 0 : 1);
  const arrived = useSharedValue(entrance ? 0 : 1);
  const barsOn = useSharedValue(1);
  const lift = useSharedValue(0);

  const motion = useViewerGestures({
    count: view.files.length,
    startIndex,
    size,
    aspect: known ?? size.width / size.height,
    video: isVideo,
    onIndex: setIndex,
    onTap: () => {
      if (isVideo) {
        if (player?.playing) player.pause();
        else player?.play();
        return;
      }
      setDetails(false);
      setBars((on) => !on);
    },
    onSkip: skip,
    onDismiss: () => {
      if (details) {
        setDetails(false);
        motion.restore();
      } else {
        void close();
      }
    },
    onSwipeUp: () => {
      setBars(true);
      setDetails(true);
    },
    onZoomSettled: (scale) => setSharp((on) => scale > SHARP_AT || (on && scale > 1.01)),
  });

  const away = problem?.kind === "unreachable";
  const copy = sync?.copyUri(data) ?? null;
  // The saved copy stands in only while the PC can't be reached.
  const localVideo = away ? copy : null;
  const videoSource = useMemo(() => {
    if (!session || data.kind !== "video") return null;
    if (localVideo) return { uri: localVideo };
    if (away) return null;
    const { uri, headers } = originalSource(session, data);
    return { uri, headers };
    // `connection` is here to retry a video that failed while the PC was away.
  }, [session, data, connection, away, localVideo]);
  // Not the last file's player: it is released as soon as its page lets it go.
  const player = clip && clip.uri === videoSource?.uri ? clip.player : null;

  function skip(direction: -1 | 1) {
    if (!player) return;
    player.seekBy(direction * SKIP_SECONDS);
    setFlash((previous) => {
      const again = previous && previous.direction === direction && Date.now() - previous.id < 800;
      return { id: Date.now(), direction, seconds: (again ? previous.seconds : 0) + SKIP_SECONDS };
    });
  }
  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(null), 600);
    return () => clearTimeout(timer);
  }, [flash]);

  useEffect(() => {
    barsOn.value = withTiming(bars ? 1 : 0, BARS);
  }, [bars, barsOn]);
  useEffect(() => {
    lift.value = withTiming(details ? -Math.round(Math.max(0, sheetHeight - FILMSTRIP_HEIGHT) / 2) : 0, BASE);
  }, [details, sheetHeight, lift]);
  useEffect(() => {
    setSharp(false);
    setFlash(null);
  }, [index]);
  // Worklets take these out of `motion`: the whole object holds the gesture, which can't go to the UI thread.
  const { dragX, dragY, pulled } = motion;

  /** The viewer hides at most one tile, so taking the next one gives the last one back. */
  function claimAway(key: string | null) {
    releaseAway.current?.();
    releaseAway.current = key === null ? null : holdAway(key);
  }

  // Whatever is still on its way when the viewer goes must not touch the grid again.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      enterFlight.current?.cancel();
      closeFlight.current?.cancel();
      if (fading.current) clearTimeout(fading.current);
      claimAway(null);
    };
  }, []);

  // The tile of the file on screen stays empty, as if the picture had come out of it.
  useEffect(() => {
    if (phase !== "open") return;
    let current = true;
    const take = (found: HeroSpot | null) => {
      if (current && mounted.current && !leaving.current) claimAway(found?.key ?? null);
    };
    const found = hero?.findSync(file.id);
    if (found !== undefined) take(found);
    else void hero?.find(file.id, false).then(take);
    return () => {
      current = false;
    };
  }, [file.id, phase]);

  // Light over the black while the viewer is up; the screens underneath take it back as it starts to leave.
  useEffect(() => {
    setStatusBarStyle(phase === "closing" ? "auto" : "light");
  }, [phase]);
  useEffect(() => () => setStatusBarStyle("auto"), []);

  /** The picture grows out of its tile while the black fades in behind it; the bars follow a moment later. */
  function enter(box: Rect) {
    const start = (found: HeroSpot | null) => {
      if (!mounted.current || leaving.current) return;
      shown.value = withTiming(1, BASE);
      arrived.value = withDelay(120, withTiming(1, BARS));
      if (!found || !session) {
        opened.current = true;
        setPhase("open");
        return;
      }
      claimAway(found.key);
      // A file of unknown size flies as a square; waiting to learn its shape would hold up the opening.
      const to = containRect(box, known ?? 1);
      const flight = fly({ source: thumbOf(data, session, sync, away), from: found.rect, to, spring: "hero" });
      enterFlight.current = flight;
      void flight.landed.then(() => {
        if (!mounted.current || leaving.current) return;
        enterFlight.current = null;
        opened.current = true;
        setPhase("open");
        flight.end();
      });
    };
    const found = hero?.findSync(file.id);
    if (found !== undefined) start(found);
    else if (hero) void hero.find(file.id, false).then(start);
    else start(null);
  }

  function fadeOut(timing: typeof BASE | typeof FAST) {
    claimAway(null);
    setPhase("closing");
    shown.value = withTiming(0, timing);
    fading.current = setTimeout(onClose, timing.duration);
  }

  /** The picture flies back into its tile from wherever the finger left it. */
  async function close() {
    if (leaving.current || !mounted.current) return;
    leaving.current = true;
    setMenu(false);
    setDetails(false);
    player?.pause();
    arrived.value = withTiming(0, FAST);
    // Closed while still opening: there is no picture at rest to fly back, so it just fades.
    if (!opened.current) {
      enterFlight.current?.cancel();
      enterFlight.current = null;
      fadeOut(FAST);
      return;
    }
    const box = stageBox.current;
    const found = box ? ((await hero?.find(file.id, true)) ?? null) : null;
    if (!mounted.current) return;
    if (!box || !found || !session) {
      fadeOut(BASE);
      return;
    }
    const picture = containRect(box, known ?? 1);
    const scale = motion.scale.value * (1 - motion.pulled.value * DISMISS_SHRINK);
    const from = {
      left: picture.left + (picture.width * (1 - scale)) / 2 + motion.x.value + motion.dragX.value,
      top: picture.top + (picture.height * (1 - scale)) / 2 + motion.y.value + motion.dragY.value,
      width: picture.width * scale,
      height: picture.height * scale,
    };
    // What is dimmed now is where the fade starts from.
    shown.value = shown.value * (1 - motion.pulled.value * 0.9);
    motion.pulled.value = 0;
    claimAway(found.key);
    const flight = fly({ source: thumbOf(data, session, sync, away), from, to: found.rect, spring: "hero" });
    closeFlight.current = flight;
    setPhase("closing");
    shown.value = withTiming(0, BASE);
    await flight.landed;
    if (!mounted.current) return;
    // Let go of it first: it fades over the tile by itself, after the viewer is gone.
    closeFlight.current = null;
    claimAway(null);
    onClose();
    flight.end();
  }

  useBackLayer(true, () => void close());

  const backdrop = useAnimatedStyle(() => ({ opacity: shown.value * (1 - pulled.value * 0.9) }));
  const fromTop = useAnimatedStyle(() => {
    const on = arrived.value * barsOn.value;
    return { opacity: on * (1 - Math.min(1, pulled.value * 8)), transform: [{ translateY: -8 * (1 - on) }] };
  });
  const fromBottom = useAnimatedStyle(() => {
    const on = arrived.value * barsOn.value;
    return { opacity: on * (1 - Math.min(1, pulled.value * 8)), transform: [{ translateY: 8 * (1 - on) }] };
  });
  // A file dragged away, or lifted over its details, takes the stage along, so the stage can always clip.
  const staged = useAnimatedStyle(() => ({
    transform: [{ translateX: dragX.value }, { translateY: dragY.value + lift.value }, { scale: 1 - pulled.value * DISMISS_SHRINK }],
  }));

  if (!session) return null;
  const title = viewerTitle(file);
  // The one on screen is there from the first frame, hidden, so its file loads while the picture is in the air.
  const pages = (opened.current ? [index - 1, index, index + 1] : [index]).filter((page) => page >= 0 && page < view.files.length);
  const favorite = listing?.accounts.find((account) => account.folder === file.account)?.favorites?.includes(file.postKey) ?? false;
  let note: string | null = null;
  if (away) {
    if (copy) note = "Can't reach your PC. Showing the saved offline copy.";
    else if (isVideo) note = "This video isn't saved on this phone. It plays when your PC can be reached.";
    else if (!loaded.has(file.id)) note = "This photo isn't saved on this phone. It shows in full when your PC can be reached.";
  }
  const message = actions.message?.text ?? note;

  const download = {
    label: "Download",
    off: actions.busy,
    blocked: actions.blocked.transfer,
    icon: <SaveIcon color={ON_STAGE} />,
    onPress: () => void actions.save([data]),
  };
  const star = {
    label: "Favorite",
    pressed: favorite,
    blocked: actions.blocked.favorite,
    icon: (
      <Pop on={favorite}>
        <StarIcon color={ON_STAGE} filled={favorite} />
      </Pop>
    ),
    onPress: () => void actions.favorite(file.account, [file.postKey], !favorite),
  };
  const info = {
    label: "Details",
    pressed: details,
    icon: <InfoIcon color={ON_STAGE} />,
    onPress: () => setDetails((on) => !on),
  };
  const trash = onDeleted
    ? {
        label: "Delete",
        off: actions.busy,
        blocked: actions.blocked.remove,
        icon: <TrashIcon color={ON_STAGE} />,
        onPress: () => actions.remove(file.account, [data], (ids) => onDeleted(index, ids)),
      }
    : null;
  const groups = [[download], [star, info], trash ? [trash] : []];

  return (
    <View accessibilityViewIsModal style={StyleSheet.absoluteFill} pointerEvents={phase === "closing" ? "none" : "auto"}>
      {/* What the viewer's glass shows, so it never looks through to the grid underneath. */}
      <Backdrop active={glass && !solid} style={StyleSheet.absoluteFill}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: STAGE }, backdrop]} />
      </Backdrop>
      <View style={styles.fill}>
        <Animated.View style={[styles.header, { paddingTop: insets.top }, fromTop]} pointerEvents={bars ? "auto" : "none"}>
          <Round label="Close" onPress={() => void close()}>
            <BackIcon color={ON_STAGE} />
          </Round>
          <View style={styles.titles} accessibilityLiveRegion="polite">
            <Text numberOfLines={1} style={[type.body, styles.day]}>
              {title.day}
            </Text>
            <Text numberOfLines={1} style={[type.small, styles.sub]}>
              {title.sub}
            </Text>
          </View>
          <View ref={more} collapsable={false}>
            <Round
              label="More options"
              onPress={() => {
                rememberAnchor(more.current);
                setMenu(true);
              }}
            >
              <MoreIcon color={ON_STAGE} strokeWidth={3} />
            </Round>
          </View>
        </Animated.View>

        <Animated.View
          collapsable={false}
          style={[styles.fill, styles.clip, staged]}
          onLayout={(event) => {
            // The viewer covers the window from its corner, so this is already where the stage is in the window.
            const { x, y, width, height } = event.nativeEvent.layout;
            stageBox.current = { left: x, top: y, width, height };
            setSize((current) => (current.width === width && current.height === height ? current : { width, height }));
            if (entrance && !entered.current) {
              entered.current = true;
              enter(stageBox.current);
            }
          }}
        >
          <GestureDetector gesture={motion.gesture}>
            <Animated.View style={StyleSheet.absoluteFill} collapsable={false}>
              <View style={[StyleSheet.absoluteFill, phase !== "open" && styles.hidden]}>
                {pages.map((page) => {
                  const entry = view.files[page]!;
                  const source = view.source.get(entry.id)!;
                  return (
                    <Page key={entry.id} page={page} motion={motion} width={size.width}>
                      <PageContent
                        session={session}
                        file={entry}
                        data={source}
                        thumb={thumbOf(source, session, sync, away)}
                        connection={connection}
                        away={away}
                        copy={sync?.copyUri(source) ?? null}
                        preview={scrubbing}
                        sharp={sharp && page === index}
                        onLoaded={(aspect) => {
                          if (aspect) setMeasured((current) => (current[entry.id] ? current : { ...current, [entry.id]: aspect }));
                          setLoaded((current) => (current.has(entry.id) ? current : new Set(current).add(entry.id)));
                        }}
                        // The PC may be gone before anything else has noticed.
                        onFailed={() => void refresh()}
                      />
                      {page === index && videoSource && opened.current ? (
                        <ViewerVideo
                          key={videoSource.uri}
                          ref={video}
                          source={videoSource}
                          autoplay={prefs.videoAutoplay}
                          muted={prefs.videoMuted}
                          loop={loop}
                          speed={speed}
                          onPlayer={setClip}
                        />
                      ) : null}
                    </Page>
                  );
                })}
              </View>
            </Animated.View>
          </GestureDetector>
          <SkipFlash flash={flash} />
          {message ? (
            <View style={styles.message} pointerEvents="none">
              <Text accessibilityRole={actions.message ? "alert" : undefined} style={[type.small, styles.messageText]}>
                {message}
              </Text>
            </View>
          ) : null}
        </Animated.View>

        {videoSource && !details ? (
          <Animated.View style={[styles.videoControls, fromBottom]} pointerEvents={bars ? "auto" : "none"}>
            {player ? (
              <VideoControls
                key={videoSource.uri}
                player={player}
                duration={data.duration}
                muted={prefs.videoMuted}
                speed={speed}
                onMuted={(videoMuted) => setVideoPrefs({ videoMuted })}
                onSpeed={setSpeed}
                onSkip={skip}
                onFullscreen={() => void video.current?.enterFullscreen()}
              />
            ) : null}
          </Animated.View>
        ) : null}

        <Animated.View style={[styles.filmstrip, fromBottom]} pointerEvents={bars ? "auto" : "none"}>
          {opened.current ? (
            <Animated.View entering={entrance ? FadeIn.duration(FAST.duration) : undefined}>
              <Filmstrip
                view={view}
                index={index}
                onScrub={setScrubbing}
                onPick={(next) => {
                  motion.show(next);
                  setIndex(next);
                }}
              />
            </Animated.View>
          ) : null}
        </Animated.View>
        <Animated.View
          accessibilityRole="toolbar"
          style={[styles.toolbar, { paddingBottom: Math.max(16, insets.bottom) }, fromBottom]}
          pointerEvents={bars ? "auto" : "none"}
          onLayout={(event) => setToolbarHeight(event.nativeEvent.layout.height)}
        >
          {groups.map((group, at) => (
            <Group key={at}>
              {group.map((tool) => (
                <Tool key={tool.label} {...tool} onBlocked={(why) => actions.say(why, true)} />
              ))}
            </Group>
          ))}
        </Animated.View>
      </View>

      {detailsUsed.current ? (
        <View style={[styles.details, { bottom: toolbarHeight, height: window.height * 0.75 }]} pointerEvents="box-none">
          <Sheet inline scrim={false} open={details} onClose={() => setDetails(false)} onHeight={setSheetHeight}>
            <ViewerDetails file={file} size={data.width && data.height ? { width: data.width, height: data.height } : null} />
          </Sheet>
        </View>
      ) : null}

      {menuUsed.current ? (
        <Menu open={menu} onClose={() => setMenu(false)}>
          <SheetRow
            label="Share"
            icon={(color) => <ShareIcon color={color} size={20} />}
            disabled={actions.busy || Boolean(actions.blocked.transfer)}
            hint={actions.blocked.transfer}
            onPress={() => {
              setMenu(false);
              void actions.share(data);
            }}
          />
          {isVideo ? <SheetHeading>Video</SheetHeading> : null}
          {isVideo ? (
            <SheetRow
              label="Loop"
              checked={loop}
              onPress={() => {
                setMenu(false);
                setLoop((on) => !on);
              }}
            />
          ) : null}
          {isVideo ? (
            <SheetRow
              label="Autoplay"
              checked={prefs.videoAutoplay}
              onPress={() => {
                setMenu(false);
                setVideoPrefs({ videoAutoplay: !prefs.videoAutoplay });
              }}
            />
          ) : null}
        </Menu>
      ) : null}
    </View>
  );
}

/** The player lives only as long as a video's page is on screen, so a photo never makes one. */
function ViewerVideo({
  source,
  autoplay,
  muted,
  loop,
  speed,
  onPlayer,
  ref,
}: {
  source: { uri: string; headers?: Record<string, string> };
  autoplay: boolean;
  muted: boolean;
  loop: boolean;
  speed: number;
  onPlayer: (clip: { uri: string; player: VideoPlayer } | null) => void;
  ref: Ref<VideoView>;
}) {
  const player = useVideoPlayer(source, (created) => {
    created.timeUpdateEventInterval = 0.25;
    created.muted = muted;
    created.loop = loop;
    created.playbackRate = speed;
    if (autoplay) created.play();
  });
  useEffect(() => {
    player.muted = muted;
    player.loop = loop;
    player.playbackRate = speed;
  }, [player, muted, loop, speed]);
  useEffect(() => {
    onPlayer({ uri: source.uri, player });
    return () => onPlayer(null);
  }, [player]);
  return <VideoSurface ref={ref} player={player} />;
}

/** A button in the header: plain in Classic, on a circle of glass in Liquid Glass. */
function Round({ label, onPress, children }: { label: string; onPress: () => void; children: ReactNode }) {
  const { glass } = useLook();
  const button = (
    <PressScale accessibilityRole="button" accessibilityLabel={label} to={0.9} dim={0.6} onPress={onPress} style={styles.tool}>
      {children}
    </PressScale>
  );
  return glass ? (
    <Glass clear control radius={TOUCH / 2}>
      {button}
    </Glass>
  ) : (
    button
  );
}

/** Classic spreads the tools evenly; Liquid Glass puts those that belong together in one capsule. */
function Group({ children }: { children: ReactNode[] }) {
  const { glass } = useLook();
  if (!glass) return <>{children}</>;
  if (children.length === 0) return <View style={styles.tool} />;
  return (
    <Glass clear control radius={TOUCH / 2 + 4} style={styles.capsule}>
      {children}
    </Glass>
  );
}

function Tool({
  label,
  icon,
  off,
  pressed,
  blocked,
  onPress,
  onBlocked,
}: {
  label: string;
  icon: ReactNode;
  off?: boolean;
  pressed?: boolean;
  /** Why it can't be done. The button looks off, and pressing it says why. */
  blocked?: string | null;
  onPress: () => void;
  onBlocked: (why: string) => void;
}) {
  return (
    <PressScale
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: off || Boolean(blocked), selected: pressed }}
      disabled={off}
      to={0.9}
      onPress={() => (blocked ? onBlocked(blocked) : onPress())}
      style={styles.tool}
    >
      <View style={(off || blocked) && styles.off}>{icon}</View>
    </PressScale>
  );
}

function Page({ page, motion, width, children }: { page: number; motion: ViewerMotion; width: number; children: ReactNode }) {
  const { pager, active, x, y, scale, pulled } = motion;
  const style = useAnimatedStyle(() => {
    const offset = (page - pager.value) * (width + PAGE_GAP);
    if (active.value !== page) {
      // The neighbours get out of the way while a file is dragged off.
      return { opacity: pulled.value > 0.01 ? 0 : 1, transform: [{ translateX: offset }, { translateY: 0 }, { scale: 1 }] };
    }
    return { opacity: 1, transform: [{ translateX: offset + x.value }, { translateY: y.value }, { scale: scale.value }] };
  });
  return <Animated.View style={[StyleSheet.absoluteFill, style]}>{children}</Animated.View>;
}

const PageContent = memo(
  function PageContent({
    session,
    file,
    data,
    thumb,
    connection,
    away,
    copy,
    preview,
    sharp,
    onLoaded,
    onFailed,
  }: {
    session: Session;
    file: ViewerFile;
    data: OfflineIndexFile;
    thumb: ImageSource;
    connection: number;
    away: boolean;
    /** The offline copy on this phone, when there is one. */
    copy: string | null;
    /** The filmstrip is passing by: the thumbnail is enough. */
    preview: boolean;
    /** Zoomed in, so every pixel is needed. */
    sharp: boolean;
    /** The picture is on screen in full; the aspect is its width over height. */
    onLoaded: (aspect: number | null) => void;
    onFailed: () => void;
  }) {
    const [failed, setFailed] = useState(-1);
    if (data.kind === "video" || preview) {
      return <Image source={thumb} cachePolicy="memory-disk" contentFit="contain" transition={0} style={StyleSheet.absoluteFill} />;
    }
    const local = copy !== null && (away || failed === connection);
    const source = local ? { uri: copy } : originalSource(session, data);
    return (
      <>
        <Image
          key={`${connection}|${local}`}
          accessibilityLabel={file.item.name}
          source={source}
          // The thumbnail shows at once, and stays if there is nothing better.
          placeholder={thumb}
          placeholderContentFit="contain"
          contentFit="contain"
          cachePolicy={local ? "memory" : "disk"}
          transition={0}
          onLoad={(event) => onLoaded(event.source.width && event.source.height ? event.source.width / event.source.height : null)}
          onError={() => {
            if (local) return;
            setFailed(connection);
            if (!away) onFailed();
          }}
          style={StyleSheet.absoluteFill}
        />
        {/* Decoding at full size is slow, so it waits until a zoom asks for the detail. */}
        {sharp ? (
          <Image
            source={source}
            contentFit="contain"
            cachePolicy={local ? "memory" : "disk"}
            allowDownscaling={false}
            transition={0}
            style={StyleSheet.absoluteFill}
          />
        ) : null}
      </>
    );
  },
  (a, b) =>
    a.session === b.session &&
    a.data === b.data &&
    a.thumb.uri === b.thumb.uri &&
    a.connection === b.connection &&
    a.away === b.away &&
    a.copy === b.copy &&
    a.preview === b.preview &&
    a.sharp === b.sharp,
);

const styles = StyleSheet.create({
  fill: { flex: 1 },
  clip: { overflow: "hidden" },
  hidden: { opacity: 0 },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: 4, minHeight: 56 },
  titles: { flex: 1, alignItems: "center" },
  day: { color: ON_STAGE, fontWeight: "600", lineHeight: 18 },
  sub: { color: ON_STAGE, opacity: 0.7, fontVariant: ["tabular-nums"] },
  toolbar: { flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 24, paddingTop: 4 },
  capsule: { flexDirection: "row", gap: 8, padding: 4 },
  tool: { width: TOUCH, height: TOUCH, alignItems: "center", justifyContent: "center" },
  off: { opacity: 0.35 },
  message: { position: "absolute", left: 12, right: 12, bottom: 8, backgroundColor: "rgba(14,14,14,0.75)", borderRadius: 10, padding: 8 },
  messageText: { color: ON_STAGE, textAlign: "center" },
  details: { position: "absolute", left: 0, right: 0 },
  // Both keep their height before what goes in them is mounted, so the stage never resizes under the picture.
  videoControls: { minHeight: VIDEO_CONTROLS_HEIGHT },
  filmstrip: { height: FILMSTRIP_HEIGHT },
});
