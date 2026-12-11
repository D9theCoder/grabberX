import { Slider } from "@onlymoein/liquidglass-native";
import { Pressable, StyleSheet, View } from "react-native";
import { GLASS_STYLES, STANDARD_GLASS } from "../core/glass-settings";
import type { GlassSettings } from "../core/glass-settings";
import { TextButton } from "./controls";
import { Backdrop, Glass } from "./glass";
import { Group, Row, Segmented, StackedRow, SwitchRow } from "./group";
import { useLook } from "./look";
import { Text } from "./text";
import { TOUCH, type, useColors, useShape } from "./theme";

const COLORS = [
  { value: "#0a84ff", label: "Blue" },
  { value: "#bf5af2", label: "Purple" },
  { value: "#ff375f", label: "Pink" },
  { value: "#ff9f0a", label: "Orange" },
  { value: "#30d158", label: "Green" },
];

/** The settings of the Liquid Glass look, as many as the glass library has. */
export function GlassOptions() {
  const colors = useColors();
  const { glassSettings: settings, setGlassSettings } = useLook();
  const set = (patch: Partial<GlassSettings>) => setGlassSettings({ ...settings, ...patch });
  const changed = JSON.stringify(settings) !== JSON.stringify(STANDARD_GLASS);

  return (
    <Group title="Glass">
      <Preview />
      <Row label="Style">
        <Segmented label="Style" value={settings.style} options={GLASS_STYLES} onChange={(style) => set({ style })} />
      </Row>
      <StackedRow label="Tint">
        <Swatches label="Tint" value={settings.tint} none={{ label: "None", color: null }} choices={COLORS} onChange={(tint) => set({ tint })} />
      </StackedRow>
      {settings.tint ? (
        <StackedRow label={`Tint strength: ${settings.strength}%`}>
          <Slider
            accessibilityLabel="Tint strength"
            min={10}
            max={70}
            step={5}
            value={settings.strength}
            tint={colors.accent}
            onValueChange={(strength) => set({ strength })}
          />
        </StackedRow>
      ) : null}
      <SwitchRow label="Buttons react to touch" value={settings.touch} onChange={(touch) => set({ touch })} />
      <SwitchRow label="Shrink the tab bar on scroll" value={settings.shrinkTabs} onChange={(shrinkTabs) => set({ shrinkTabs })} />
      <StackedRow label="Selected tab color">
        <Swatches
          label="Selected tab color"
          value={settings.tabColor}
          none={{ label: "Default", color: colors.accent }}
          // The default is blue already.
          choices={COLORS.slice(1)}
          onChange={(tabColor) => set({ tabColor })}
        />
      </StackedRow>
      <Row label="Standard glass">
        <TextButton label="Reset" accessibilityLabel="Reset the glass" disabled={!changed} onPress={() => setGlassSettings(STANDARD_GLASS)} />
      </Row>
    </Group>
  );
}

/** Glass shows little on a plain page, so here is something for it to bend while the settings are changed. */
function Preview() {
  const colors = useColors();
  const shape = useShape();
  return (
    <View style={[styles.preview, { borderTopLeftRadius: shape.group, borderTopRightRadius: shape.group }]}>
      <Backdrop style={StyleSheet.absoluteFill}>
        <View style={styles.stripes}>
          {["#0a84ff", "#30d158", "#ffd60a", "#ff9f0a", "#ff375f", "#bf5af2", "#5e5ce6"].map((color) => (
            <View key={color} style={[styles.stripe, { backgroundColor: color }]} />
          ))}
        </View>
        <View style={styles.middle}>
          <Text style={styles.word}>grabberX</Text>
        </View>
      </Backdrop>
      <Glass control radius={TOUCH / 2 + 4} style={styles.pill}>
        <Text style={[type.label, { color: colors.ink }]}>Preview</Text>
      </Glass>
    </View>
  );
}

function Swatches({
  label,
  value,
  none,
  choices,
  onChange,
}: {
  label: string;
  value: string | null;
  /** The first swatch, which sets nothing. Without a colour it is drawn crossed out. */
  none: { label: string; color: string | null };
  choices: ReadonlyArray<{ value: string; label: string }>;
  onChange: (value: string | null) => void;
}) {
  const colors = useColors();
  const options = [
    { value: null, label: none.label, color: none.color },
    ...choices.map((choice) => ({ ...choice, color: choice.value })),
  ];
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.swatches}>
      {options.map((option) => {
        const on = option.value === value;
        return (
          <Pressable
            key={option.label}
            accessibilityRole="radio"
            accessibilityLabel={`${label}: ${option.label}`}
            accessibilityState={{ checked: on }}
            onPress={() => onChange(option.value)}
            style={[styles.ring, { borderColor: on ? colors.accent : "transparent" }]}
          >
            <View style={[styles.swatch, { backgroundColor: option.color ?? colors.paper, borderColor: colors.line }]}>
              {option.color ? null : <View style={[styles.slash, { backgroundColor: colors.danger }]} />}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  preview: { height: 128, overflow: "hidden", alignItems: "center", justifyContent: "center" },
  stripes: { flex: 1, flexDirection: "row" },
  stripe: { flex: 1 },
  middle: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  word: { color: "#ffffff", fontSize: 56, lineHeight: 68, fontWeight: "700" },
  pill: { height: TOUCH + 8, paddingHorizontal: 40, alignItems: "center", justifyContent: "center" },
  swatches: { flexDirection: "row", justifyContent: "space-between" },
  ring: { width: TOUCH, height: TOUCH, borderRadius: TOUCH / 2, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  swatch: { width: 30, height: 30, borderRadius: 15, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden", alignItems: "center", justifyContent: "center" },
  slash: { width: 2, height: 36, transform: [{ rotate: "45deg" }] },
});
