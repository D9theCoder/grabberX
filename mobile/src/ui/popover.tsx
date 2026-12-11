import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, useWindowDimensions } from "react-native";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { placeMenu } from "../core/look";
import type { Rect } from "../core/look";
import { lastAnchor } from "./anchor";
import { Backdrop, Glass } from "./glass";
import { useLook } from "./look";

const WIDTH = 272;
const POPOVER_RADIUS = 28;

/** A glass panel that grows out of the control that opened it. Back and a tap outside close it. */
export function Popover({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  const screen = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { still } = useLook();
  const [anchor, setAnchor] = useState<Rect | null>(null);
  const grown = useSharedValue(0);

  useEffect(() => {
    if (!open) {
      grown.value = 0;
      return;
    }
    setAnchor(lastAnchor());
    grown.value = still ? 1 : withTiming(1, { duration: 220, easing: Easing.out(Easing.cubic) });
  }, [open, still, grown]);

  const growing = useAnimatedStyle(() => ({ opacity: grown.value, transform: [{ scale: 0.4 + 0.6 * grown.value }] }));
  const { origin, maxHeight, ...position } = placeMenu(anchor, screen, insets, WIDTH);

  return (
    <Modal visible={open} transparent animationType="none" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <Pressable accessibilityLabel="Close" style={StyleSheet.absoluteFill} onPress={onClose} />
      <Animated.View style={[styles.panel, position, { transformOrigin: origin }, growing]}>
        {/* This is a window of its own, with nothing of the screen in it to blur. */}
        <Backdrop value={null}>
          <Glass radius={POPOVER_RADIUS}>
            <ScrollView bounces={false} keyboardShouldPersistTaps="handled" style={[styles.scroll, { maxHeight }]} contentContainerStyle={styles.content}>
              {children}
            </ScrollView>
          </Glass>
        </Backdrop>
      </Animated.View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  panel: { position: "absolute", width: WIDTH },
  scroll: { borderRadius: POPOVER_RADIUS },
  content: { paddingVertical: 8 },
});
