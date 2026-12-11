import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { placeMenu } from "../core/look";
import { lastAnchor } from "./anchor";
import { Glass } from "./glass";
import { SPRING } from "./motion";
import { Portal, useBackLayer } from "./portal";

const WIDTH = 272;
const POPOVER_RADIUS = 28;

interface PopoverProps {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}

/** A glass panel that grows out of the control that opened it, and shrinks back into it. */
export function Popover({ open, children, onClose }: PopoverProps) {
  const [present, setPresent] = useState(open);
  useLayoutEffect(() => {
    if (open) setPresent(true);
  }, [open]);
  const shown = useRef(children);
  if (open) shown.current = children;
  if (!present) return null;
  return (
    <Portal>
      <Bubble open={open} onClose={onClose} onGone={() => setPresent(false)}>
        {shown.current}
      </Bubble>
    </Portal>
  );
}

function Bubble({ open, onClose, onGone, children }: PopoverProps & { onGone: () => void }) {
  const screen = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [anchor] = useState(lastAnchor);
  const grown = useSharedValue(0);
  useBackLayer(open, onClose);

  useEffect(() => {
    if (open) {
      grown.value = withSpring(1, SPRING.menu);
      return;
    }
    grown.value = withTiming(0, { duration: 140 }, (done) => {
      "worklet";
      if (done) scheduleOnRN(onGone);
    });
  }, [open]);

  const growing = useAnimatedStyle(() => ({ opacity: Math.min(1, grown.value * 2), transform: [{ scale: 0.4 + 0.6 * grown.value }] }));
  const { origin, maxHeight, ...position } = placeMenu(anchor, screen, insets, WIDTH);

  return (
    <>
      {open ? <Pressable accessibilityLabel="Close" style={StyleSheet.absoluteFill} onPress={onClose} /> : null}
      <Animated.View style={[styles.panel, position, { transformOrigin: origin }, growing]} pointerEvents={open ? "auto" : "none"}>
        <Glass surface radius={POPOVER_RADIUS}>
          {/* Clips what scrolls, not the glass's shadow. */}
          <View style={styles.clip}>
            <ScrollView bounces={false} keyboardShouldPersistTaps="handled" style={{ maxHeight }} contentContainerStyle={styles.content}>
              {children}
            </ScrollView>
          </View>
        </Glass>
      </Animated.View>
    </>
  );
}

const styles = StyleSheet.create({
  panel: { position: "absolute", width: WIDTH },
  clip: { borderRadius: POPOVER_RADIUS, overflow: "hidden" },
  content: { paddingVertical: 8 },
});
