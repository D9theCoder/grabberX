import { memo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { GLASS_BENDS, GLASS_STYLES, GLASS_SURFACES, GLASS_TEMPOS, glassStyleOf, hasFace, STANDARD_GLASS } from "../core/glass-settings";
import { TextButton } from "./controls";
import { Backdrop, Glass, GlassRow } from "./glass";
import { Disclosure, Group, Row, Segmented, SliderRow, StackedRow, SwitchRow } from "./group";
import { SaveIcon, SearchIcon, StarIcon } from "./icons";
import { useGlassSettings, useLook } from "./look";
import { Text } from "./text";
import { SEEN, type, useColors, useShape } from "./theme";

const COLORS = [
  { value: "#0a84ff", label: "Blue" },
  { value: "#bf5af2", label: "Purple" },
  { value: "#ff375f", label: "Pink" },
  { value: "#ff9f0a", label: "Orange" },
  { value: "#30d158", label: "Green" },
];

type SliderKey = "transparency" | "frost" | "blur" | "bend" | "edge" | "fringe" | "magnify" | "saturation" | "shine" | "shadow";

/** `only`: the kind of glass that has it. Hybrid and Frosted are `faced`. */
const SLIDERS: ReadonlyArray<{ key: SliderKey; label: string; max: number; only?: "faced" | "liquid" }> = [
  { key: "transparency", label: "Transparency", max: 100 },
  { key: "frost", label: "Frost", max: 200, only: "faced" },
  { key: "blur", label: "Blur", max: 20, only: "liquid" },
  { key: "bend", label: "Edge bending", max: 200 },
  { key: "edge", label: "Edge width", max: 200, only: "faced" },
  { key: "fringe", label: "Color fringe", max: 100 },
  { key: "magnify", label: "Magnify", max: 100 },
  { key: "saturation", label: "Color strength", max: 200 },
  { key: "shine", label: "Shine", max: 200 },
  { key: "shadow", label: "Shadow", max: 200 },
];

const SWITCHES = [
  { key: "pointerLight", label: "Light follows touch" },
  { key: "tiltLight", label: "Light follows tilt" },
  { key: "stretch", label: "Buttons stretch when pressed" },
  { key: "merge", label: "Buttons that touch melt together" },
  { key: "shrinkTabs", label: "Shrink the tab bar on scroll" },
] as const;

function valueText(key: SliderKey, value: number): string {
  if (value === STANDARD_GLASS[key]) return "Standard";
  return key === "blur" ? `${value} px` : `${value}%`;
}

/** The settings of the Liquid Glass look: the PC's (`src/components/glass-settings-group.tsx`) and the tab bar's. */
export const GlassOptions = memo(function GlassOptions() {
  const colors = useColors();
  const settings = useGlassSettings();
  const { setGlassSettings: set } = useLook();
  const faced = hasFace(settings.surface);
  // Which glass it is stays as chosen: Reset is for how that glass looks.
  const standard = { ...STANDARD_GLASS, surface: settings.surface };
  // What only the other type has is out of sight, so it alone gives Reset nothing to do.
  const hidden = faced ? { blur: 0, bendStyle: "rim" as const } : { frost: 100, edge: 100 };
  const changed = JSON.stringify({ ...settings, ...hidden }) !== JSON.stringify({ ...standard, ...hidden });

  return (
    <Group title="Glass">
      <Preview />
      <Row label="Glass type" info="Hybrid blurs what is behind it. Liquid shows it sharp and bends it more. Frosted is milkier and quieter.">
        <Segmented label="Glass type" value={settings.surface} options={GLASS_SURFACES} onChange={(surface) => set({ surface })} />
      </Row>
      <Row label="Style">
        <Segmented<string>
          label="Style"
          value={glassStyleOf(settings)}
          options={GLASS_STYLES}
          onChange={(value) => {
            const style = GLASS_STYLES.find((entry) => entry.value === value);
            if (style) set({ transparency: style.transparency, blur: style.blur, frost: style.frost });
          }}
        />
      </Row>
      <StackedRow label="Tint">
        <Swatches label="Tint" value={settings.tint} none={{ label: "None", color: null }} choices={COLORS} onChange={(tint) => set({ tint })} />
      </StackedRow>
      <StackedRow label="Selected tab color">
        <Swatches
          label="Selected tab color"
          value={settings.tabColor}
          none={{ label: "Default", color: faced ? colors.ink : colors.accent }}
          // Liquid's default is blue already.
          choices={faced || settings.tabColor === COLORS[0]!.value ? COLORS : COLORS.slice(1)}
          onChange={(tabColor) => set({ tabColor })}
        />
      </StackedRow>
      <Disclosure label="Fine-tune">
        {SLIDERS.filter(({ only }) => !only || (only === "faced") === faced).map(({ key, label, max }) => (
          <SliderRow key={key} label={label} max={max} value={settings[key]} text={valueText(key, settings[key])} onChange={(value) => set({ [key]: value })} />
        ))}
        {faced ? null : (
          <Row label="Bend shape">
            <Segmented label="Bend shape" value={settings.bendStyle} options={GLASS_BENDS} onChange={(bendStyle) => set({ bendStyle })} />
          </Row>
        )}
      </Disclosure>
      <Disclosure label="Touch and motion">
        <Row label="Motion speed" hint="How fast menus open and close.">
          <Segmented label="Motion speed" value={settings.tempo} options={GLASS_TEMPOS} onChange={(tempo) => set({ tempo })} />
        </Row>
        {SWITCHES.map(({ key, label }) => (
          <SwitchRow key={key} label={label} value={settings[key]} onChange={(on) => set({ [key]: on })} />
        ))}
      </Disclosure>
      <Row label="Standard glass">
        <TextButton label="Reset" accessibilityLabel="Reset the glass" disabled={!changed} onPress={() => set(standard)} />
      </Row>
    </Group>
  );
});

/** Glass shows little on a plain page, so here is something for it to bend while the settings are changed. */
function Preview() {
  const colors = useColors();
  const shape = useShape();
  const { solid } = useLook();
  return (
    <View style={[styles.preview, { borderTopLeftRadius: shape.group, borderTopRightRadius: shape.group }]}>
      <Backdrop active={!solid} local style={StyleSheet.absoluteFill}>
        <View style={styles.stripes}>
          {["#0a84ff", "#30d158", "#ffd60a", "#ff9f0a", "#ff375f", "#bf5af2", "#5e5ce6"].map((color) => (
            <View key={color} style={[styles.stripe, { backgroundColor: color }]} />
          ))}
        </View>
        <View style={styles.middle}>
          <Text style={styles.word}>grabberX</Text>
        </View>
      </Backdrop>
      <GlassRow>
        <Glass control radius={PREVIEW_HEIGHT / 2} style={styles.buttons}>
          {[SearchIcon, StarIcon, SaveIcon].map((Icon, index) => (
            <View key={index} style={styles.button}>
              <Icon color={colors.ink} />
            </View>
          ))}
        </Glass>
        <Glass control radius={PREVIEW_HEIGHT / 2} style={styles.pill}>
          <Text style={[type.label, { color: colors.ink }]}>Preview</Text>
        </Glass>
      </GlassRow>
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

const PREVIEW_HEIGHT = SEEN + 8;

const styles = StyleSheet.create({
  // Close enough that pulling one button towards the other melts them together.
  preview: { height: 128, overflow: "hidden", flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  stripes: { flex: 1, flexDirection: "row" },
  stripe: { flex: 1 },
  middle: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  word: { color: "#ffffff", fontSize: 56, lineHeight: 68, fontWeight: "700" },
  buttons: { height: PREVIEW_HEIGHT, flexDirection: "row", paddingHorizontal: 4 },
  button: { width: SEEN, height: PREVIEW_HEIGHT, alignItems: "center", justifyContent: "center" },
  pill: { height: PREVIEW_HEIGHT, paddingHorizontal: 28, alignItems: "center", justifyContent: "center" },
  swatches: { flexDirection: "row", justifyContent: "space-between" },
  ring: { width: SEEN, height: SEEN, borderRadius: SEEN / 2, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  swatch: { width: 30, height: 30, borderRadius: 15, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden", alignItems: "center", justifyContent: "center" },
  slash: { width: 2, height: 36, transform: [{ rotate: "45deg" }] },
});
