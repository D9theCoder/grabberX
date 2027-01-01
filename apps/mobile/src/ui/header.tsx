import { useNavigation } from "expo-router";
import { Children, isValidElement } from "react";
import type { ReactElement, ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { MenuAnchor, useAnchorBody } from "./anchor";
import { InToolbar, TextButton } from "./controls";
import { ConnectionLabel, ConnectionPill, useConnectionLabel } from "./detached";
import { Glass, GlassRow } from "./glass";
import { openSettings } from "./go";
import { ArrowBackIcon, BackIcon, CloseIcon, SettingsIcon } from "./icons";
import { useLook } from "./look";
import { IconButton, InTopBar } from "./material";
import { useBarTitle, useNameBar } from "./bar-title";
import { bars, SEEN, space, type, useColors } from "./theme";
import { Text } from "./text";

/** A screen's buttons, with the one for Settings before the menu of what is used less, which stays at the end. */
function useActions(children: ReactNode, settings: boolean): ReactElement[] {
  const colors = useColors();
  const navigation = useNavigation();
  const actions = Children.toArray(children).filter(isValidElement);
  if (!settings) return actions;
  const gear = <TextButton key="settings" accessibilityLabel="Settings" icon={<SettingsIcon color={colors.accent} />} onPress={() => openSettings(navigation)} />;
  const last = actions.at(-1) as ReactElement<{ menu?: boolean }> | undefined;
  return last?.props.menu ? [...actions.slice(0, -1), gear, last] : [...actions, gear];
}

/** The row at the top of every screen: a way back on the left, buttons on the right. The first screen of a tab has Settings among them. */
export function Header({
  back,
  title,
  start,
  middle,
  quiet,
  children,
}: {
  back?: { label: string; onPress: () => void };
  /** The screen's name, centred, for a screen with no large title of its own. */
  title?: string;
  /** Stands where the way back would, on a screen that has none. */
  start?: ReactNode;
  /** Shown between the two in Liquid Glass. It says itself when the PC can't be reached. */
  middle?: ReactNode;
  /** Leaves out "Detached" and "Offline", on a screen that says so itself. */
  quiet?: boolean;
  children?: ReactNode;
}) {
  const colors = useColors();
  const { glass, material } = useLook();
  const actions = useActions(children, back === undefined);
  const connection = useConnectionLabel();
  const label = quiet ? null : connection;
  if (material) return <TopAppBar back={back} title={title} start={start} label={label}>{actions}</TopAppBar>;
  const name = title ? (
    <Text accessibilityRole="header" numberOfLines={1} style={[type.body, styles.name, { color: colors.ink }]}>
      {title}
    </Text>
  ) : null;
  // Under the title and out of its way, so the title stays where it is when the label comes or goes.
  const under = name && label ? <ConnectionLabel label={label} style={styles.under} /> : null;
  if (glass) {
    return (
      <GlassRow>
        <View style={styles.floating} pointerEvents="box-none">
          {back ? (
            <Capsule>
              <TextButton accessibilityLabel={`Back to ${back.label}`} icon={<BackIcon color={colors.ink} />} onPress={back.onPress} />
            </Capsule>
          ) : (
            <InToolbar value>{start ?? <View />}</InToolbar>
          )}
          {middle || name || label ? (
            <View style={styles.middle} pointerEvents="box-none">
              {middle ??
                (name ? (
                  // On glass like the buttons beside it, as the page scrolls sharp under it.
                  <Glass radius={SEEN / 2} style={styles.count}>
                    {name}
                    {label ? <ConnectionLabel label={label} style={styles.inName} /> : null}
                  </Glass>
                ) : label ? (
                  <ConnectionPill label={label} />
                ) : null)}
            </View>
          ) : null}
          {/* With nothing on the right, the name still needs the back button's width there to stay in the middle. */}
          {name && actions.length === 0 ? <View style={styles.balance} /> : <ToolbarButtons>{actions}</ToolbarButtons>}
        </View>
      </GlassRow>
    );
  }
  return (
    <View style={styles.header}>
      {name ? (
        <View style={styles.centred} pointerEvents="box-none">
          {name}
          {under}
        </View>
      ) : null}
      {back ? <TextButton label={back.label} accessibilityLabel={`Back to ${back.label}`} icon={<BackIcon color={colors.accent} />} onPress={back.onPress} style={styles.back} /> : <View style={styles.start}>{start}</View>}
      {/* Between the buttons rather than in the middle of the screen, where an album's buttons reach. */}
      {label && !name ? (
        <View style={styles.between} pointerEvents="box-none">
          <ConnectionLabel label={label} />
        </View>
      ) : null}
      <View style={styles.end}>{actions}</View>
    </View>
  );
}

/**
 * Material's top app bar: 64 dp, the way back an arrow, the screen's name beside it, actions on discs at the end. A screen
 * with a large title of its own has that under the bar, and its name comes up into the bar once it has scrolled away.
 */
function TopAppBar({
  back,
  title,
  start,
  label,
  children,
}: {
  back?: { label: string; onPress: () => void };
  title?: string;
  start?: ReactNode;
  label: ReturnType<typeof useConnectionLabel>;
  children?: ReactNode;
}) {
  const colors = useColors();
  const { name, shown } = useBarTitle();
  const arriving = useAnimatedStyle(() => {
    const share = shown?.value ?? 0;
    return { opacity: share, transform: [{ translateY: 12 * (1 - share) }] };
  }, [shown]);
  return (
    <View style={styles.material}>
      {back ? (
        <IconButton tone="tonal" label={`Back to ${back.label}`} icon={(color) => <ArrowBackIcon color={color} />} color={colors.ink} onPress={back.onPress} />
      ) : start ? (
        <View style={styles.start}>{start}</View>
      ) : null}
      <View style={[styles.materialTitle, styles.materialMiddle, !back && !start && styles.materialAlone]} pointerEvents="box-none">
        {title ? (
          <Text accessibilityRole="header" numberOfLines={1} style={[type.title, { color: colors.ink }]}>
            {title}
          </Text>
        ) : name && !label && !start ? (
          // The large title itself is what a screen reader reads.
          <Animated.View style={arriving} importantForAccessibility="no-hide-descendants">
            <Text numberOfLines={1} style={[type.title, { color: colors.ink }]}>
              {name}
            </Text>
          </Animated.View>
        ) : null}
        {label ? <ConnectionLabel label={label} style={title ? [styles.materialUnder, !back && !start && styles.materialAlone] : styles.materialLabel} /> : null}
      </View>
      <InTopBar value>
        <View style={styles.end}>{children}</View>
      </InTopBar>
    </View>
  );
}

/** The header while choosing items: leave on the left, how many in the middle, take them all on the right. */
export function SelectHeader({ title, onCancel, onSelectAll }: { title: string; onCancel: () => void; onSelectAll: () => void }) {
  const colors = useColors();
  const { glass, material } = useLook();
  if (material) {
    // Material's contextual top app bar: close, the count, then the action.
    return (
      <View style={styles.material}>
        <IconButton tone="tonal" label="Cancel" icon={(color) => <CloseIcon color={color} />} color={colors.ink} onPress={onCancel} />
        <Text accessibilityLiveRegion="polite" numberOfLines={1} style={[type.title, styles.materialTitle, styles.numbers, { color: colors.ink }]}>
          {title}
        </Text>
        <TextButton label="Select all" onPress={onSelectAll} />
      </View>
    );
  }
  if (glass) {
    return (
      <GlassRow>
        <View style={styles.floating} pointerEvents="box-none">
          <View style={styles.side}>
            <Capsule>
              <TextButton accessibilityLabel="Cancel" icon={<CloseIcon color={colors.ink} />} onPress={onCancel} />
            </Capsule>
          </View>
          <Glass radius={SEEN / 2} style={styles.count}>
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

/**
 * One body for buttons that belong together: a circle round a single icon, longer for more. A menu one of them opens
 * swells out of the whole of it. Another `height` is for one that stands by the tab bar.
 */
export function Capsule({ height = SEEN, children }: { height?: number; children: ReactNode }) {
  const body = useAnchorBody();
  const buttons = <InToolbar value>{children}</InToolbar>;
  return (
    <MenuAnchor body={body}>
      <Glass control radius={height / 2} style={[styles.capsule, { height, borderRadius: height / 2 }]}>
        {buttons}
      </Glass>
    </MenuAnchor>
  );
}

/** Words each have glass of their own and come first; icons share one capsule, as the PC's button groups do. */
function ToolbarButtons({ children }: { children: ReactNode }) {
  const buttons = Children.toArray(children).filter(isValidElement) as ReactElement<{ label?: string }>[];
  const words = buttons.filter((button) => button.props.label);
  const icons = buttons.filter((button) => !button.props.label);
  return (
    <View style={styles.buttons} pointerEvents="box-none">
      {words.map((button) => (
        <Capsule key={button.key}>{button}</Capsule>
      ))}
      {icons.length > 0 ? <Capsule>{icons}</Capsule> : null}
    </View>
  );
}

export function LargeTitle({
  title,
  subtitle,
  inset = true,
  aside,
}: {
  title: string;
  subtitle?: string | null;
  inset?: boolean;
  /** At the end of the title's line, for what would keep the name out of Material's bar. */
  aside?: ReactNode;
}) {
  const colors = useColors();
  useNameBar(title);
  const block = (
    <View style={[styles.titleBlock, inset && { paddingHorizontal: space.screen }, aside !== undefined && styles.beside]}>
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
  if (aside === undefined) return block;
  return (
    <View style={styles.titleLine}>
      {block}
      {aside}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { height: bars.header, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: space.tight },
  floating: { height: bars.header, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: space.medium, gap: space.small },
  // Lines up with the large title under it; a way back has room inside its own button.
  start: { paddingLeft: space.medium },
  end: { flexDirection: "row" },
  centred: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, alignItems: "center", justifyContent: "center" },
  name: { fontWeight: "600" },
  balance: { width: SEEN },
  middle: { flex: 1, alignSelf: "stretch", alignItems: "center", justifyContent: "center" },
  between: { flex: 1, alignSelf: "stretch", alignItems: "center", justifyContent: "center", paddingHorizontal: space.tight },
  under: { position: "absolute", bottom: 0 },
  inName: { alignSelf: "center", marginTop: -2 },
  buttons: { flexDirection: "row", gap: space.small },
  // The gap a chevron needs is in its own drawing.
  back: { gap: 2, flexShrink: 1 },
  capsule: { flexDirection: "row" },
  side: { width: 110, alignItems: "flex-start" },
  sideEnd: { alignItems: "flex-end" },
  count: { height: SEEN, justifyContent: "center", paddingHorizontal: space.screen, flexShrink: 1 },
  countText: { fontWeight: "600", fontVariant: ["tabular-nums"] },
  selectTitle: { flex: 1, textAlign: "center", fontWeight: "600", fontVariant: ["tabular-nums"] },
  titleBlock: { paddingBottom: space.medium },
  titleLine: { flex: 1, flexDirection: "row", alignItems: "center", gap: space.medium },
  beside: { flex: 1 },
  material: { height: bars.materialHeader, flexDirection: "row", alignItems: "center", paddingHorizontal: space.tight, gap: space.tight },
  materialTitle: { flex: 1, paddingHorizontal: space.tight },
  materialAlone: { paddingLeft: space.medium },
  materialMiddle: { alignSelf: "stretch", justifyContent: "center" },
  materialUnder: { position: "absolute", left: 0, bottom: 1, paddingLeft: space.tight },
  materialLabel: { alignSelf: "flex-start" },
  numbers: { fontVariant: ["tabular-nums"] },
});
