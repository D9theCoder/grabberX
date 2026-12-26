import { memo, useCallback, useEffect, useRef, useState } from "react";
import * as Haptics from "expo-haptics";
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import type { ScrollViewInstance } from "react-native";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import type { AccountView } from "../core/library";
import { ON_STAGE } from "../ui/theme";
import { Thumb } from "./thumb";

// The numbers of the PC's phone filmstrip.
const HEIGHT = 44;
const FRAME = 26;
const STRIDE = FRAME + 2;
const GROW = 14;
const ASIDE = 6;
const SETTLE_MS = 140;
export const FILMSTRIP_HEIGHT = HEIGHT + 16;

/**
 * The files around the current one, with the current one in the middle. Scrolling it by hand walks through the
 * files: whatever passes the middle becomes current. Only the frames near the middle are drawn.
 */
export const Filmstrip = memo(function Filmstrip({
  view,
  index,
  onPick,
  onScrub,
}: {
  view: AccountView;
  index: number;
  onPick: (index: number) => void;
  /** True while the strip is scrolled by hand, so the viewer can show each passing file cheaply. */
  onScrub: (scrubbing: boolean) => void;
}) {
  const { width } = useWindowDimensions();
  const strip = useRef<ScrollViewInstance>(null);
  const byHand = useRef(false);
  /** A finger is on the strip: a still finger is no reason to settle. */
  const touching = useRef(false);
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const current = useRef(index);
  const [middle, setMiddle] = useState(index);
  const centreOf = (position: number) => position * STRIDE + FRAME / 2;
  // Frames are memoized, so a new index redraws only the ones that moved: both callbacks keep their identity.
  const press = useCallback(
    (position: number) => {
      // A tap can land while a hand scroll is still settling, which would then never say it is over.
      if (byHand.current) onScrub(false);
      byHand.current = false;
      if (position !== current.current) void Haptics.selectionAsync().catch(() => {});
      onPick(position);
    },
    [onPick, onScrub],
  );

  useEffect(() => {
    const previous = current.current;
    current.current = index;
    // A scrub moved the index itself; moving the strip again would fight the hand.
    if (byHand.current) return;
    setMiddle(index);
    strip.current?.scrollTo({ x: centreOf(index), animated: Math.abs(index - previous) * STRIDE <= width });
  }, [index, width]);

  useEffect(
    () => () => {
      if (settle.current) clearTimeout(settle.current);
    },
    [],
  );

  /** Ends a hand scroll: the current frame eases back to the exact middle. */
  function settleSoon() {
    if (settle.current) clearTimeout(settle.current);
    settle.current = setTimeout(() => {
      settle.current = null;
      if (!byHand.current) return;
      byHand.current = false;
      onScrub(false);
      strip.current?.scrollTo({ x: centreOf(current.current), animated: true });
    }, SETTLE_MS);
  }

  const reach = Math.ceil((width * 0.8) / STRIDE);
  const from = Math.max(0, middle - reach);

  return (
    <ScrollView
      ref={strip}
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityLabel="Nearby files"
      style={styles.strip}
      contentOffset={{ x: centreOf(index), y: 0 }}
      scrollEventThrottle={16}
      onScrollBeginDrag={() => {
        byHand.current = true;
        touching.current = true;
        if (settle.current) clearTimeout(settle.current);
        onScrub(true);
      }}
      onScroll={(event) => {
        const x = event.nativeEvent.contentOffset.x;
        const found = Math.min(view.files.length - 1, Math.max(0, Math.floor(x / STRIDE)));
        if (Math.abs(found - middle) > 4 || byHand.current) setMiddle(found);
        if (!byHand.current) return;
        if (found !== current.current) {
          current.current = found;
          void Haptics.selectionAsync().catch(() => {});
          onPick(found);
        }
        // A fling reports no end of its own on every phone: quiet scrolling means it stopped. So each scroll after the
        // finger lifts starts the wait again, and a scroll that arrives after the drag's end can't cancel it for good.
        if (touching.current) return;
        settleSoon();
      }}
      onScrollEndDrag={() => {
        touching.current = false;
        settleSoon();
      }}
      onMomentumScrollBegin={() => {
        if (settle.current) clearTimeout(settle.current);
      }}
      onMomentumScrollEnd={settleSoon}
    >
      <View style={{ height: HEIGHT, width: view.files.length * STRIDE - 2 + width }}>
        {view.files.slice(from, middle + reach + 1).map((file, offset) => {
          const position = from + offset;
          const chosen = position === index;
          const shift = chosen ? -GROW / 2 : Math.sign(position - index) * (GROW / 2 + ASIDE);
          return (
            <Frame
              key={file.id}
              file={view.source.get(file.id)!}
              position={position}
              left={width / 2 + position * STRIDE + shift}
              chosen={chosen}
              onPress={press}
            />
          );
        })}
      </View>
    </ScrollView>
  );
});

const Frame = memo(function Frame({
  file,
  position,
  left,
  chosen,
  onPress,
}: {
  file: OfflineIndexFile;
  position: number;
  left: number;
  chosen: boolean;
  onPress: (position: number) => void;
}) {
  return (
    <View style={[styles.frame, { left, width: FRAME + (chosen ? GROW : 0) }, chosen ? styles.chosen : styles.other]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`File ${position + 1}`}
        accessibilityState={{ selected: chosen }}
        style={StyleSheet.absoluteFill}
        onPress={() => onPress(position)}
      >
        <Thumb file={file} />
      </Pressable>
    </View>
  );
});

const styles = StyleSheet.create({
  strip: { flexGrow: 0, paddingVertical: 8 },
  frame: { position: "absolute", top: 0, height: HEIGHT, borderRadius: 6, overflow: "hidden" },
  chosen: { opacity: 1, outlineWidth: 2, outlineColor: ON_STAGE, outlineStyle: "solid" },
  other: { opacity: 0.55 },
});
