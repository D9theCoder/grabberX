import { Image } from "expo-image";
import type { ImageSource } from "expo-image";
import { memo, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { thumbSources } from "../core/api";
import { phoneCopyOf } from "../core/phone-files";
import type { Session } from "../core/api";
import type { ThumbEngine } from "../core/thumb-engine";
import { keptCopyOf, subscribeKept } from "../state/keep";
import { useMedia } from "../state/library-context";
import { PlayIcon } from "../ui/icons";
import { SWING_MS } from "@grabberx/shared/lib/motion-core";
import { useLook } from "../ui/look";
import { Text } from "../ui/text";
import { useColors } from "../ui/theme";

const MAX_TRACKED = 4000;

function track<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > MAX_TRACKED) map.delete(map.keys().next().value!);
}

// How far down the list a file's thumbnail was found, so a recycled tile and a flying picture go straight there.
const found = new Map<string, { step: number; connection: unknown }>();

const keyOf = (file: OfflineIndexFile, away: boolean, whole: string | null) => `${file.id}|${file.v}|${away}|${whole !== null}`;

// Width over height of each thumbnail that has loaded, which is that of its file.
const shapes = new Map<string, number>();

export const shapeOf = (id: string): number | undefined => shapes.get(id);

/** Drops cached thumbnail fallback steps and aspect ratios, e.g. on unpair. */
export function clearThumbCaches(): void {
  found.clear();
  shapes.clear();
}

let drawn: ((id: string) => void) | null = null;

/** Says that something `whenDrawn` may be waiting for is now on screen. */
export function markDrawn(id: string): void {
  drawn?.(id);
}

/** Calls `done` once each of `ids` has been marked drawn, or after `patience` ms. Returns how to give up. */
export function whenDrawn(ids: Iterable<string>, patience: number, done: () => void): () => void {
  const left = new Set(ids);
  const stop = () => {
    clearTimeout(timer);
    if (drawn === seen) drawn = null;
  };
  const finish = () => {
    stop();
    done();
  };
  const seen = (id: string) => {
    if (left.delete(id) && left.size === 0) finish();
  };
  const timer = setTimeout(finish, patience);
  drawn = seen;
  return stop;
}

/**
 * The copy to show of a file besides its original: none for a photo this phone downloaded itself, whose original is
 * here; else the file this phone keeps by choice.
 */
export function copyFor(file: OfflineIndexFile): string | null {
  const own = phoneCopyOf(file.id);
  if (own) return file.kind === "video" ? own.uri : null;
  return keptCopyOf(file);
}

/** The thumbnail a tile of this file is showing. */
export function thumbOf(file: OfflineIndexFile, session: Session, thumbs: ThumbEngine | null, away: boolean): ImageSource {
  const whole = pictureHere(file);
  const sources = thumbSources(session, file, thumbs?.thumbUri(file) ?? null, away, whole);
  return sources[Math.min(found.get(keyOf(file, away, whole))?.step ?? 0, sources.length - 1)]!();
}

/** A photo saved on this phone, which can stand in for its own thumbnail. */
const pictureHere = (file: OfflineIndexFile) => (file.kind === "image" ? copyFor(file) : null);

/** Fills its parent with the file's thumbnail. */
export const Thumb = memo(function Thumb({ file }: { file: OfflineIndexFile }) {
  const { session, connection, thumbs, away } = useMedia();
  const whole = useSyncExternalStore(subscribeKept, () => pictureHere(file));
  const key = keyOf(file, away, whole);
  const attempt = `${key}|${connection}`;
  const [failure, setFailure] = useState({ attempt: "", step: 0 });
  // Which attempt has painted, so the tile stops breathing under it.
  const [shown, setShown] = useState("");
  const earlier = found.get(key);
  const step = failure.attempt === attempt ? failure.step : earlier?.connection === connection ? earlier.step : 0;
  const saved = thumbs?.thumbUri(file) ?? null;
  // Online, the saved one shows at once under the PC's sharper one, and stands in for it if that fails.
  const usable = away || step > 0 ? saved : null;
  // One object for as long as it names the same picture, so scrolling doesn't keep handing the image new props.
  const source = useMemo(
    () => (session ? thumbSources(session, file, usable, away, whole)[step]?.() : undefined),
    // `connection` goes up when Google Drive's list arrives, which adds places to look.
    [session, file.id, file.v, usable, away, whole, step, connection],
  );

  if (!session) return null;
  if (!source) return <Missing video={file.kind === "video"} label={away ? "Not saved" : file.filename} />;
  return (
    <>
      {shown === attempt ? null : <Loading />}
      <Image
        source={source}
        placeholder={usable === null && saved ? saved : undefined}
        placeholderContentFit="cover"
        recyclingKey={attempt}
        cachePolicy="memory-disk"
        contentFit="cover"
        transition={0}
        onLoad={({ source: { width, height } }) => {
          if (width && height) track(shapes, file.id, width / height);
        }}
        onDisplay={() => {
          markDrawn(file.id);
          setShown(attempt);
        }}
        onError={() => {
          const next = step + 1;
          if (next < thumbSources(session, file, saved, away, whole).length) track(found, key, { step: next, connection });
          setFailure({ attempt, step: next });
        }}
        style={StyleSheet.absoluteFill}
      />
    </>
  );
});

// A thumbnail on its way over the network. Nothing at first, so one that comes from the cache never flickers; after
// that the tile breathes, every waiting tile on one native-driven value that runs only while a tile is waiting.
const LOADING_AFTER_MS = 250;
const breath = new Animated.Value(0);
const breathOpacity = breath.interpolate({ inputRange: [0, 1], outputRange: [0, 0.08] });
const STILL_OPACITY = 0.04;
const BREATH = { duration: SWING_MS, easing: Easing.inOut(Easing.ease), useNativeDriver: true };
let breathing = 0;
let loop: Animated.CompositeAnimation | null = null;

function startBreathing() {
  breathing += 1;
  if (breathing > 1) return;
  loop = Animated.loop(Animated.sequence([Animated.timing(breath, { ...BREATH, toValue: 1 }), Animated.timing(breath, { ...BREATH, toValue: 0 })]));
  loop.start();
}

function stopBreathing() {
  breathing -= 1;
  if (breathing > 0) return;
  loop?.stop();
  loop = null;
  breath.setValue(0);
}

/** Under the picture, so the picture covers it the moment it paints. Apart, as `Missing` is, for the theme. */
function Loading() {
  const { ink } = useColors();
  const { still } = useLook();
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), LOADING_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  const breathes = late && !still;
  useEffect(() => {
    if (!breathes) return;
    startBreathing();
    return stopBreathing;
  }, [breathes]);
  if (!late) return null;
  // With Reduce motion it holds still, halfway through a breath.
  return <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: ink, opacity: still ? STILL_OPACITY : breathOpacity }]} />;
}

/** Apart, so the thumbnails that do load don't each listen for the colour scheme. */
function Missing({ video, label }: { video: boolean; label: string }) {
  const colors = useColors();
  return (
    <View style={styles.missing}>
      {video ? <PlayIcon color={colors.ink2} size={20} /> : null}
      <Text numberOfLines={1} ellipsizeMode="middle" style={[styles.name, { color: colors.ink2 }]}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  missing: { flex: 1, alignItems: "center", justifyContent: "center", padding: 4, gap: 4 },
  name: { fontSize: 11, maxWidth: "100%" },
});
