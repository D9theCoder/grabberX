/** A limit on storage, as the PC's `SizeLimit`: ready-made sizes, one of your own, and what a lower one removes, said first. */
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { limitNote, parseSizeGB, sizeChoices, sizeIndex, sizeInGB, sizeLabel, usedAndFree } from "@grabberx/shared/lib/storage";
import type { SizeRange } from "@grabberx/shared/lib/storage";
import { withAlpha } from "../core/material-color";
import { PrimaryButton, SecondaryButton, useCapsuleFill } from "./controls";
import { FieldRow, Group } from "./group";
import { useHeadingCase, useLook } from "./look";
import { ripple } from "./material";
import { Sheet } from "./overlays";
import { Slider } from "./slider";
import { Text } from "./text";
import { space, type, useColors, useMaterial, useShape } from "./theme";

export interface SizeLimit {
  /** "Limit for offline copies". */
  title: string;
  /** In MB; null is no limit, which only a control with `none` can have. */
  value: number | null;
  range: SizeRange;
  /** Offers no limit at all, under this name. */
  none?: string;
  /** What is stored now, where that is known. */
  usedBytes?: number | null;
  freeBytes?: number | null;
  room?: { fixedBytes?: number; trimTo?: number };
  /** What goes first when the limit is lowered, or what the limit means. */
  first?: string;
  onSave: (mb: number | null) => void;
}

/** Shows `limit` while it is set. Nothing is saved until the last button. */
export function SizeSheet({ limit, onClose }: { limit: SizeLimit | null; onClose: () => void }) {
  return (
    <Sheet solid open={limit !== null} onClose={onClose}>
      {limit ? <SizeForm {...limit} onClose={onClose} /> : null}
    </Sheet>
  );
}

function SizeForm({ title, value, range, none, usedBytes = null, freeBytes = null, room, first, onSave, onClose }: SizeLimit & { onClose: () => void }) {
  const colors = useColors();
  const shape = useShape();
  const heading = useHeadingCase();
  // Fixed when the sheet opens: sizes that arrive later must not move the slider's stops.
  const [choices] = useState(() => sizeChoices(range, value, usedBytes === null || freeBytes === null ? null : usedBytes + freeBytes));
  const [size, setSize] = useState(value);
  const [typed, setTyped] = useState(value === null ? "" : sizeInGB(value));
  const [error, setError] = useState<string | null>(null);

  function choose(next: number | null) {
    setSize(next);
    setTyped(next === null ? "" : sizeInGB(next));
    setError(null);
  }

  function write(text: string) {
    setTyped(text);
    const parsed = parseSizeGB(text, range);
    setError("error" in parsed ? parsed.error : null);
    if ("mb" in parsed) setSize(parsed.mb);
  }

  const label = size === null ? (none ?? "") : sizeLabel(size);
  const last = choices.length - 1;
  return (
    <View style={styles.form}>
      <Text accessibilityRole="header" style={[type.title, { color: colors.ink }]}>
        {heading(title)}
      </Text>
      <View>
        <Text accessibilityLiveRegion="polite" numberOfLines={1} style={[type.display, styles.numbers, { color: colors.ink }]}>
          {label}
        </Text>
        <Text style={[type.small, styles.numbers, { color: colors.ink2 }]}>{usedAndFree(usedBytes, freeBytes)}</Text>
      </View>
      <Group>
        <View style={[styles.slider, { paddingHorizontal: shape.rowPadding }]}>
          <Slider label="Size" valueText={label} max={last} value={size === null ? last : sizeIndex(choices, size)} onChange={(index) => choose(choices[index]!)} />
        </View>
        <FieldRow label="Or type a size (GB)" keyboard="decimal-pad" value={typed} onChange={write} />
      </Group>
      <View accessibilityRole="radiogroup" accessibilityLabel="Ready-made sizes" style={styles.chips}>
        {choices.map((choice) => (
          <Chip key={choice} label={sizeLabel(choice)} on={choice === size} onPress={() => choose(choice)} />
        ))}
        {none ? <Chip label={none} on={size === null} onPress={() => choose(null)} /> : null}
      </View>
      {/* Room for the longest of these, so the buttons stay where they are while the slider moves. */}
      <Text accessibilityLiveRegion="polite" style={[type.small, styles.note, styles.numbers, { color: error ? colors.danger : colors.ink2 }]}>
        {error ?? (size === null ? "" : limitNote(usedBytes, size, room, first))}
      </Text>
      <View style={styles.buttons}>
        <SecondaryButton plain label="Cancel" onPress={onClose} style={styles.fill} />
        <PrimaryButton
          label={size === null ? "Remove limit" : `Set to ${label}`}
          disabled={error !== null}
          onPress={() => {
            if (size !== value) onSave(size);
            onClose();
          }}
          style={styles.fill}
        />
      </View>
    </View>
  );
}

/** One of a few sizes: Material's filter chip, a painted capsule in Liquid Glass, and a filled one in Classic. */
function Chip({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  const colors = useColors();
  const m = useMaterial();
  const capsule = useCapsuleFill();
  const { glass, material } = useLook();
  const ink = material ? (on ? m.onSecondaryContainer : m.onSurfaceVariant) : on ? colors.onAccent : colors.ink;
  const face = material
    ? { backgroundColor: on ? m.secondaryContainer : "transparent", borderColor: on ? m.secondaryContainer : m.outlineVariant, borderWidth: 1, borderRadius: 8 }
    : on
      ? { backgroundColor: colors.accent, borderRadius: 16 }
      : glass
        ? [capsule, { borderRadius: 16 }]
        : { backgroundColor: withAlpha(colors.ink, 0.07), borderRadius: 16 };
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: on }}
      android_ripple={material ? ripple(ink) : undefined}
      hitSlop={{ top: 6, bottom: 6 }}
      onPress={onPress}
      style={({ pressed }) => [styles.chip, face, pressed && !material && styles.pressed]}
    >
      <Text style={[type.small, styles.numbers, styles.chipText, { color: ink }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  form: { paddingHorizontal: space.screen, paddingTop: space.small, gap: space.screen },
  numbers: { fontVariant: ["tabular-nums"] },
  slider: { paddingVertical: space.small },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: space.small, rowGap: space.medium },
  chip: { height: 32, paddingHorizontal: space.medium, justifyContent: "center", overflow: "hidden" },
  chipText: { fontWeight: "500" },
  pressed: { opacity: 0.5 },
  note: { minHeight: 3 * type.small.lineHeight },
  buttons: { flexDirection: "row", gap: space.medium },
});
