/** The controls over a photo or video. Classic: dark panels. Liquid Glass: clear glass floating over the media. */
import { BlurTargetView } from "expo-blur";
import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { TextButton } from "./controls";
import { Backdrop, Glass, useBackdrop } from "./glass";
import { CloseIcon } from "./icons";
import { useLook } from "./look";
import { ON_STAGE, space, TOUCH, type } from "./theme";

export function Stage({ media, children }: { media: ReactNode; children: ReactNode }) {
  const { glass } = useLook();
  const { ref, target } = useBackdrop();
  if (!glass) {
    return (
      <>
        {media}
        {children}
      </>
    );
  }
  return (
    <>
      <BlurTargetView ref={ref} style={StyleSheet.absoluteFill}>
        {media}
      </BlurTargetView>
      <Backdrop value={target}>{children}</Backdrop>
    </>
  );
}

export function StageTop({ title, subtitle, onClose }: { title: string; subtitle: string; onClose: () => void }) {
  const { glass } = useLook();
  const insets = useSafeAreaInsets();
  const close = <TextButton accessibilityLabel="Close" icon={<CloseIcon color={ON_STAGE} />} onPress={onClose} />;
  const titles = (
    <>
      <Text style={[type.label, styles.text]} numberOfLines={1}>
        {title}
      </Text>
      <Text style={[type.small, styles.faint]} numberOfLines={1}>
        {subtitle}
      </Text>
    </>
  );
  if (glass) {
    return (
      <View style={[styles.floatingTop, { paddingTop: insets.top + space.tight }]} pointerEvents="box-none">
        <Glass clear radius={TOUCH / 2}>
          {close}
        </Glass>
        <View style={styles.middle} pointerEvents="none">
          <Glass clear radius={TOUCH / 2} style={styles.titlePill}>
            {titles}
          </Glass>
        </View>
        <View style={styles.balance} />
      </View>
    );
  }
  return (
    <View style={[styles.top, { paddingTop: insets.top }]}>
      {close}
      <View style={styles.titles}>{titles}</View>
      <View style={styles.spacer} />
    </View>
  );
}

/** A box for something over the media. `style` is how Classic draws it. */
export function StagePanel({ style, children }: { style: StyleProp<ViewStyle>; children: ReactNode }) {
  const { glass } = useLook();
  if (glass) {
    return (
      <Glass clear radius={26} style={[style, styles.bare]}>
        {children}
      </Glass>
    );
  }
  return <View style={style}>{children}</View>;
}

/** Under the media: Classic puts the buttons on one dark panel, Liquid Glass lets their capsules float. */
export function StageActions({ children }: { children: ReactNode }) {
  return useLook().glass ? <>{children}</> : <View style={styles.actions}>{children}</View>;
}

const styles = StyleSheet.create({
  top: { flexDirection: "row", alignItems: "center", paddingHorizontal: 4, paddingBottom: 6, backgroundColor: "rgba(14,14,14,0.75)" },
  floatingTop: { flexDirection: "row", alignItems: "center", paddingHorizontal: space.medium, gap: space.small },
  titles: { flex: 1, alignItems: "center", paddingTop: 4 },
  middle: { flex: 1, alignItems: "center" },
  titlePill: { alignItems: "center", paddingHorizontal: space.screen, paddingVertical: 4, borderRadius: TOUCH / 2 },
  spacer: { width: 48 },
  balance: { width: TOUCH },
  actions: { backgroundColor: "rgba(14,14,14,0.75)", borderRadius: 14 },
  bare: { backgroundColor: "transparent", borderRadius: 26 },
  text: { color: ON_STAGE },
  faint: { color: "rgba(252,252,252,0.7)", fontVariant: ["tabular-nums"] },
});
