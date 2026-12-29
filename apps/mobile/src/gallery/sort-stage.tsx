/** The file quick sort asks about. It follows the finger, and says what letting go there does. */
import { Image } from "expo-image";
import { useIsFocused } from "expo-router";
import type { VideoPlayer } from "expo-video";
import { useEffect, useLayoutEffect, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import type { SharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import type { Verdict } from "@grabberx/shared/gallery/triage";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import type { Session } from "../core/api";
import { swipeVerdict } from "../core/new-posts";
import { wholeSource } from "../state/keep";
import { useLibrary, useMedia } from "../state/library-context";
import { usePreparedPicture, videoClipOf, videoPlayers } from "../state/media-ready";
import { Backdrop } from "../ui/glass";
import { MutedIcon, PlayIcon, VolumeIcon } from "../ui/icons";
import { useLook } from "../ui/look";
import { BASE } from "../ui/motion";
import { Text } from "../ui/text";
import { ON_STAGE, space, STAGE, type, useShape } from "../ui/theme";
import { STAGE_TOUCH, StageRound, StageSign } from "./stage-button";
import { copyFor, Thumb } from "./thumb";
import { VideoSurface } from "./video";

const WORDS: { verdict: Verdict; word: string; at: "left" | "right" | "bottom" }[] = [
  { verdict: "keep", word: "Keep", at: "left" },
  { verdict: "delete", word: "Delete", at: "right" },
  { verdict: "favorite", word: "Favorite", at: "bottom" },
];

export function SortStage({ name, data, session, onSwipe }: { name: string; data: OfflineIndexFile; session: Session; onSwipe: (verdict: Verdict) => Promise<boolean> }) {
  const { width, height } = useWindowDimensions();
  const { cover } = useShape();
  const { glass, solid } = useLook();
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const [paused, setPaused] = useState(false);

  async function letGo(verdict: Verdict) {
    if (await onSwipe(verdict)) return;
    x.value = withTiming(0, BASE);
    y.value = withTiming(0, BASE);
  }
  const pan = Gesture.Pan()
    .maxPointers(1)
    .minDistance(12)
    .onUpdate(({ translationX, translationY }) => {
      x.value = translationX;
      y.value = Math.min(0, translationY);
    })
    .onEnd(({ translationX, translationY, velocityX, velocityY }) => {
      const verdict = swipeVerdict({ x: translationX, y: translationY, vx: velocityX, vy: velocityY }, width);
      if (!verdict) {
        x.value = withTiming(0, BASE);
        y.value = withTiming(0, BASE);
        return;
      }
      if (verdict === "favorite") y.value = withTiming(-height, BASE);
      else x.value = withTiming(verdict === "keep" ? width * 1.2 : -width * 1.2, BASE);
      scheduleOnRN(letGo, verdict);
    })
    .onFinalize((_event, success) => {
      if (success) return;
      x.value = withTiming(0, BASE);
      y.value = withTiming(0, BASE);
    });
  const tap = Gesture.Tap().onEnd(() => {
    if (data.kind === "video") scheduleOnRN(setPaused, !paused);
  });
  const moved = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }] }));

  return (
    <View style={[styles.frame, { borderRadius: cover }]}>
      <Backdrop active={glass && !solid} style={StyleSheet.absoluteFill}>
        <View style={[StyleSheet.absoluteFill, styles.ground]} />
        <GestureDetector gesture={Gesture.Exclusive(pan, tap)}>
          <Animated.View accessible accessibilityRole="image" accessibilityLabel={name} style={[StyleSheet.absoluteFill, styles.ground, moved]}>
            <Thumb file={data} />
            {data.kind === "video" ? <Clip data={data} session={session} paused={paused} /> : <Picture data={data} session={session} />}
          </Animated.View>
        </GestureDetector>
      </Backdrop>
      {WORDS.map(({ verdict, word, at }) => (
        <Word key={verdict} verdict={verdict} word={word} at={at} x={x} y={y} width={width} />
      ))}
      {data.kind === "video" ? <Sound /> : null}
      {paused ? (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.middle]}>
          <PlayIcon color={ON_STAGE} size={48} />
        </View>
      ) : null}
    </View>
  );
}

function Picture({ data, session }: { data: OfflineIndexFile; session: Session }) {
  const source = wholeSource(session, data);
  const prepared = usePreparedPicture(source.uri, false);
  return prepared === "coming" ? null : <Image source={prepared ?? source} contentFit="contain" cachePolicy="memory-disk" transition={prepared ? 0 : 80} style={StyleSheet.absoluteFill} />;
}

function Clip({ data, session, paused }: { data: OfflineIndexFile; session: Session; paused: boolean }) {
  const { away } = useMedia();
  const { prefs } = useLibrary();
  const focused = useIsFocused();
  const [player, setPlayer] = useState<VideoPlayer | null>(null);
  useLayoutEffect(() => {
    const clip = videoClipOf(session, data, copyFor(data), away);
    if (!clip) return;
    const taken = videoPlayers.take(clip);
    // Smoothing stays off, as in the held preview: this is a quick look at the file as it is.
    if (taken.status === "error") void taken.replaceAsync(clip).catch(() => {});
    taken.loop = true;
    taken.playbackRate = 1;
    setPlayer(taken);
    return () => {
      taken.pause();
      taken.currentTime = 0;
      videoPlayers.give(taken);
    };
  }, [session, away, data]);
  useEffect(() => {
    if (player) player.muted = prefs.videoMuted;
  }, [player, prefs.videoMuted]);
  useEffect(() => {
    if (!player) return;
    if (paused || !focused) player.pause();
    else player.play();
  }, [player, paused, focused]);
  return player ? <VideoSurface player={player} /> : null;
}

function Sound() {
  const { prefs, setVideoPrefs } = useLibrary();
  const { glass } = useLook();
  const muted = prefs.videoMuted;
  return (
    <View style={[styles.sound, !glass && styles.soundGround]}>
      <StageRound label={muted ? "Turn sound on" : "Mute"} onPress={() => setVideoPrefs({ videoMuted: !muted })}>
        {muted ? <MutedIcon color={ON_STAGE} /> : <VolumeIcon color={ON_STAGE} />}
      </StageRound>
    </View>
  );
}

function Word({ verdict, word, at, x, y, width }: { verdict: Verdict; word: string; at: "left" | "right" | "bottom"; x: SharedValue<number>; y: SharedValue<number>; width: number }) {
  const shown = useAnimatedStyle(() => ({ opacity: swipeVerdict({ x: x.value, y: y.value, vx: 0, vy: 0 }, width) === verdict ? 1 : 0 }));
  return (
    <Animated.View pointerEvents="none" style={[styles.word, styles[at], shown]}>
      <StageSign radius={18} ground="rgba(14,14,14,0.85)" style={styles.sign}>
        <Text style={[type.label, { color: ON_STAGE }]}>{word}</Text>
      </StageSign>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  frame: { flex: 1, overflow: "hidden", backgroundColor: STAGE },
  ground: { backgroundColor: STAGE },
  middle: { alignItems: "center", justifyContent: "center" },
  word: { position: "absolute" },
  sign: { height: 36, justifyContent: "center", paddingHorizontal: space.medium },
  left: { left: space.medium, top: space.medium },
  right: { right: space.medium, top: space.medium },
  bottom: { alignSelf: "center", bottom: space.section },
  sound: { position: "absolute", right: space.small, bottom: space.small, width: STAGE_TOUCH },
  soundGround: { borderRadius: STAGE_TOUCH / 2, backgroundColor: "rgba(14,14,14,0.6)" },
});
