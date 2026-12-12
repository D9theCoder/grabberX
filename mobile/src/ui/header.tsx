import { Children, cloneElement, isValidElement } from "react";
import type { ReactElement, ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { MenuAnchor, useAnchorBody } from "./anchor";
import { InToolbar, TextButton } from "./controls";
import { Glass, GlassRow } from "./glass";
import { BackIcon, CloseIcon } from "./icons";
import { useLook } from "./look";
import { bars, space, TOUCH, type, useColors } from "./theme";
import { Text } from "./text";

/** The row at the top of every screen: a way back on the left, buttons on the right. */
export function Header({
  back,
  middle,
  children,
}: {
  back?: { label: string; onPress: () => void };
  /** Shown between the two in Liquid Glass. It takes no touches. */
  middle?: ReactNode;
  children?: ReactNode;
}) {
  const colors = useColors();
  const { glass } = useLook();
  if (glass) {
    return (
      <GlassRow>
        <View style={styles.floating} pointerEvents="box-none">
          {back ? (
            <Capsule>
              <TextButton accessibilityLabel={`Back to ${back.label}`} icon={<BackIcon color={colors.ink} />} onPress={back.onPress} />
            </Capsule>
          ) : (
            <View />
          )}
          {middle ? (
            <View style={styles.middle} pointerEvents="none">
              {middle}
            </View>
          ) : null}
          <ToolbarButtons>{children}</ToolbarButtons>
        </View>
      </GlassRow>
    );
  }
  return (
    <View style={styles.header}>
      {back ? <TextButton label={back.label} icon={<BackIcon color={colors.accent} />} onPress={back.onPress} /> : <View />}
      <View style={styles.end}>{children}</View>
    </View>
  );
}

/** The header while choosing items: leave on the left, how many in the middle, take them all on the right. */
export function SelectHeader({ title, onCancel, onSelectAll }: { title: string; onCancel: () => void; onSelectAll: () => void }) {
  const colors = useColors();
  const { glass } = useLook();
  if (glass) {
    return (
      <GlassRow>
        <View style={styles.floating} pointerEvents="box-none">
          <View style={styles.side}>
            <Capsule>
              <TextButton accessibilityLabel="Cancel" icon={<CloseIcon color={colors.ink} />} onPress={onCancel} />
            </Capsule>
          </View>
          <Glass radius={TOUCH / 2} style={styles.count}>
            <Text accessibilityLiveRegion="polite" numberOfLines={1} style={[type.label, styles.countText, { color: colors.ink }]}>
              {title}
            </Text>
          </Glass>
          <View style={[styles.side, styles.sideEnd]}>
            <Capsule>
              <TextButton label="Select all" onPress={onSelectAll} />
            </Capsule>
          </View>
        </View>
      </GlassRow>
    );
  }
  return (
    <View style={styles.header}>
      <View style={styles.side}>
        <TextButton label="Cancel" onPress={onCancel} />
      </View>
      <Text accessibilityLiveRegion="polite" style={[type.body, styles.selectTitle, { color: colors.ink }]}>
        {title}
      </Text>
      <View style={[styles.side, styles.sideEnd]}>
        <TextButton label="Select all" onPress={onSelectAll} />
      </View>
    </View>
  );
}

function Capsule({ children }: { children: ReactNode }) {
  const body = useAnchorBody();
  const buttons = <InToolbar value>{children}</InToolbar>;
  return (
    <MenuAnchor body={body} label={<View style={styles.capsule}>{buttons}</View>}>
      <Glass control radius={TOUCH / 2} style={styles.capsule}>
        {buttons}
      </Glass>
    </MenuAnchor>
  );
}

/** Each button has glass of its own, as the controls of a PC toolbar do. Words come first, then icons. */
function ToolbarButtons({ children }: { children: ReactNode }) {
  const colors = useColors();
  const buttons = Children.toArray(children).filter(isValidElement) as ReactElement<{ label?: string; icon?: ReactElement<{ color: string }> }>[];
  const words = buttons.filter((button) => button.props.label);
  const icons = buttons.filter((button) => !button.props.label);
  return (
    <View style={styles.buttons} pointerEvents="box-none">
      {words.map((button) => (
        <Capsule key={button.key}>{button}</Capsule>
      ))}
      {icons.map((button) => (
        <Capsule key={button.key}>{button.props.icon ? cloneElement(button, { icon: cloneElement(button.props.icon, { color: colors.ink }) }) : button}</Capsule>
      ))}
    </View>
  );
}

export function LargeTitle({ title, subtitle, inset = true }: { title: string; subtitle?: string | null; inset?: boolean }) {
  const colors = useColors();
  return (
    <View style={[styles.titleBlock, inset && { paddingHorizontal: space.screen }]}>
      <Text accessibilityRole="header" numberOfLines={1} style={[type.display, { color: colors.ink }]}>
        {title}
      </Text>
      {subtitle ? (
        <Text numberOfLines={2} style={[type.small, styles.numbers, { color: colors.ink2 }]}>
          {subtitle}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { height: bars.header, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: space.tight },
  floating: { height: bars.header, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: space.medium, gap: space.small },
  end: { flexDirection: "row" },
  middle: { flex: 1, alignItems: "center" },
  buttons: { flexDirection: "row", gap: space.small },
  capsule: { flexDirection: "row", minHeight: TOUCH, minWidth: TOUCH },
  side: { width: 110, alignItems: "flex-start" },
  sideEnd: { alignItems: "flex-end" },
  count: { height: TOUCH, justifyContent: "center", paddingHorizontal: space.screen, flexShrink: 1 },
  countText: { fontWeight: "600", fontVariant: ["tabular-nums"] },
  selectTitle: { flex: 1, textAlign: "center", fontWeight: "600", fontVariant: ["tabular-nums"] },
  titleBlock: { paddingBottom: space.medium },
  numbers: { fontVariant: ["tabular-nums"] },
});
