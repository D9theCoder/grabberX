import type { VideoPlayer } from "expo-video";
import { useLayoutEffect, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { FadeIn, FadeOut, ReduceMotion } from "react-native-reanimated";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { DURATION } from "@grabberx/shared/lib/motion-core";
import { useMedia } from "../state/library-context";
import { videoClipOf, videoPlayers } from "../state/media-ready";
import { space } from "../ui/theme";
import { copyFor, shapeOf, Thumb } from "./thumb";
import { VideoSurface } from "./video";

const IN = FadeIn.duration(DURATION.menu).reduceMotion(ReduceMotion.System);
const OUT = FadeOut.duration(DURATION.exit).reduceMotion(ReduceMotion.System);

/**
 * A video's muted preview for as long as the finger stays on its tile (docs/DESIGN.md §6.5). It takes no touches:
 * the finger that opened it still belongs to the grid, which closes it when the finger lifts or moves on.
 */
export function HoldPreview({ file }: { file: OfflineIndexFile }) {
  const { session, away } = useMedia();
  const { width, height } = useWindowDimensions();
  const [player, setPlayer] = useState<VideoPlayer | null>(null);

  useLayoutEffect(() => {
    if (!session) return;
    const clip = videoClipOf(session, file, copyFor(file), away);
    if (!clip) return;
    const taken = videoPlayers.take(clip);
    // Smoothing stays off (the viewer turns it on for its own player only): a preview is the file as it is.
    if (taken.status === "error") void taken.replaceAsync(clip).catch(() => {});
    taken.muted = true;
    taken.loop = true;
    taken.playbackRate = 1;
    taken.play();
    setPlayer(taken);
    return () => {
      taken.pause();
      // Opened again from the viewer, it starts at the beginning.
      taken.currentTime = 0;
      videoPlayers.give(taken);
    };
  }, [session, away, file]);

  // As big as fits with a margin, in the video's own shape; the thumbnail's until the listing knows it.
  const shape = file.width && file.height ? file.width / file.height : (shapeOf(file.id) ?? 1);
  const room = { width: width - space.screen * 2, height: height * 0.7 };
  const box = room.width / shape <= room.height ? { width: room.width, height: room.width / shape } : { width: room.height * shape, height: room.height };

  return (
    <Animated.View entering={IN} exiting={OUT} pointerEvents="none" style={[StyleSheet.absoluteFill, styles.scrim]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <View style={[styles.frame, box]}>
        <Thumb file={file} />
        {player ? <VideoSurface player={player} /> : null}
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  scrim: { backgroundColor: "rgba(0,0,0,0.6)", alignItems: "center", justifyContent: "center" },
  frame: { borderRadius: 14, overflow: "hidden", backgroundColor: "#000" },
});
