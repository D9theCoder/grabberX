import { useRef } from "react";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type { ViewInstance } from "react-native";
import { rememberAnchor } from "./anchor";
import { Glass } from "./glass";
import { useLook } from "./look";
import { space, TOUCH, useColors } from "./theme";
import { Text } from "./text";

export interface Action {
  label: string;
  icon: (color: string) => ReactNode;
  onPress: () => void;
  /** Nothing to act on. */
  disabled?: boolean;
  /** Why it can't be done. The button looks off, and pressing it says why. */
  blocked?: string | null;
  danger?: boolean;
}

/**
 * The buttons under a selection and under the viewer. Classic: equal columns, icon over word. Liquid Glass: icons
 * in a shared capsule, with Delete on its own at the end.
 */
export function ActionBar({ actions, onBlocked, onStage }: { actions: Action[]; onBlocked: (why: string) => void; onStage?: boolean }) {
  if (useLook().glass) {
    const apart = actions.filter((action) => action.label === "Delete");
    const together = actions.filter((action) => action.label !== "Delete");
    return (
      <View accessibilityRole="toolbar" style={styles.groups} pointerEvents="box-none">
        {[together, apart].map((group, index) =>
          group.length > 0 ? (
            <Glass key={index} control radius={GLASS_SIZE / 2} clear={onStage} style={[styles.capsule, index === 1 && styles.end]}>
              {group.map((action) => (
                <ActionButton key={action.label} action={action} onBlocked={onBlocked} onStage={onStage} iconOnly />
              ))}
            </Glass>
          ) : null,
        )}
      </View>
    );
  }
  return (
    <View accessibilityRole="toolbar" style={styles.bar}>
      {actions.map((action) => (
        <ActionButton key={action.label} action={action} onBlocked={onBlocked} onStage={onStage} />
      ))}
    </View>
  );
}

function ActionButton({
  action,
  onBlocked,
  onStage,
  iconOnly,
}: {
  action: Action;
  onBlocked: (why: string) => void;
  onStage?: boolean;
  iconOnly?: boolean;
}) {
  const colors = useColors();
  const button = useRef<ViewInstance>(null);
  const off = action.disabled || Boolean(action.blocked);
  const plain = iconOnly ? colors.ink : colors.accent;
  const color = off ? (onStage ? "rgba(252,252,252,0.4)" : colors.ink3) : onStage ? "#fcfcfc" : action.danger ? colors.danger : plain;
  return (
    <Pressable
      ref={button}
      accessibilityRole="button"
      accessibilityLabel={action.label}
      accessibilityState={{ disabled: off }}
      disabled={action.disabled}
      onPress={() => {
        rememberAnchor(button.current);
        if (action.blocked) onBlocked(action.blocked);
        else action.onPress();
      }}
      style={({ pressed }) => [iconOnly ? styles.round : styles.button, pressed && { opacity: 0.5 }]}
    >
      {action.icon(color)}
      {iconOnly ? null : (
        <Text numberOfLines={1} style={[styles.label, { color }]}>
          {action.label}
        </Text>
      )}
    </Pressable>
  );
}

const GLASS_SIZE = TOUCH + 12;

const styles = StyleSheet.create({
  bar: { flexDirection: "row" },
  button: { flex: 1, minHeight: TOUCH + 8, alignItems: "center", justifyContent: "center", gap: 2 },
  label: { fontSize: 11, fontWeight: "500" },
  groups: { flexDirection: "row", justifyContent: "space-between", paddingHorizontal: space.tight },
  capsule: { flexDirection: "row", paddingHorizontal: space.tight },
  end: { marginLeft: "auto" },
  round: { width: GLASS_SIZE, height: GLASS_SIZE, alignItems: "center", justifyContent: "center" },
});
