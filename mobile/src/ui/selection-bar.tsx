import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import type { LayoutChangeEvent } from "react-native";
import Animated, { SlideInDown, SlideOutDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Glass } from "./glass";
import { useLook } from "./look";
import { EASE_OUT } from "./motion";
import { Text } from "./text";
import { space, type, useColors, useShape } from "./theme";

// It comes up as the tab bar goes down.
const rise = SlideInDown.duration(250).easing(EASE_OUT);
const sink = SlideOutDown.duration(250).easing(EASE_OUT);

/** What lies at the bottom while items are chosen, in the tab bar's place. */
export function SelectionBar({ note, onLayout, children }: { note: string | null; onLayout: (event: LayoutChangeEvent) => void; children: ReactNode }) {
  const { glass } = useLook();
  const colors = useColors();
  const shape = useShape();
  const insets = useSafeAreaInsets();
  if (glass) {
    return (
      <Animated.View
        entering={rise}
        exiting={sink}
        style={[styles.floating, { paddingBottom: insets.bottom + space.small }]}
        onLayout={onLayout}
        pointerEvents="box-none"
      >
        {note ? (
          <Glass surface radius={shape.field}>
            <Text style={[type.small, styles.floatingNote, { color: colors.ink }]}>{note}</Text>
          </Glass>
        ) : null}
        {children}
      </Animated.View>
    );
  }
  return (
    <Animated.View
      entering={rise}
      exiting={sink}
      style={[styles.bar, { backgroundColor: colors.paper, borderTopColor: colors.line, paddingBottom: insets.bottom + 4 }]}
      onLayout={onLayout}
    >
      {note ? <Text style={[type.small, styles.note, { color: colors.ink2 }]}>{note}</Text> : null}
      <View>{children}</View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  bar: { position: "absolute", left: 0, right: 0, bottom: 0, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: space.tight },
  note: { textAlign: "center", paddingHorizontal: space.screen, paddingTop: space.tight },
  floating: { position: "absolute", left: space.medium, right: space.medium, bottom: 0, gap: space.small },
  floatingNote: { textAlign: "center", paddingHorizontal: space.screen, paddingVertical: space.small },
});
