import { Children, isValidElement, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Switch, View } from "react-native";
import type { KeyboardTypeOptions, ViewInstance } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Animated from "react-native-reanimated";
import { titleCase } from "../core/look";
import { rememberAnchor } from "./anchor";
import { Backdrop, Glass, useRealGlass } from "./glass";
import { useSlidingLens } from "./glass-lens";
import type { Spot } from "./glass-lens";
import { GlassSwitch } from "./glass-switch";
import { ChevronIcon } from "./icons";
import { useLook } from "./look";
import { Menu } from "./overlays";
import { SheetHeading, SheetRow } from "./overlays";
import { space, TOUCH, type, useColors, useShape } from "./theme";
import { Text, TextInput } from "./text";

export type Tone = "quiet" | "warn" | "danger";

/** Rows in one rounded box. `status` sits at the end of the title's line, which is there with or without it. */
export function Group({
  title,
  status,
  footer,
  children,
}: {
  title?: string;
  status?: { text: string; danger?: boolean } | null;
  footer?: string;
  children: ReactNode;
}) {
  const colors = useColors();
  const shape = useShape();
  const { glass } = useLook();
  const rows = Children.toArray(children).filter(isValidElement);
  return (
    <View style={styles.group}>
      {title ? (
        <View style={[styles.heading, { paddingHorizontal: shape.rowPadding }]}>
          <Text accessibilityRole="header" style={[type.label, styles.title, { color: colors.ink }]}>
            {glass ? titleCase(title) : title}
          </Text>
          <Text accessibilityLiveRegion="polite" numberOfLines={2} style={[type.small, styles.status, { color: status?.danger ? colors.danger : colors.ink2 }]}>
            {status?.text ?? ""}
          </Text>
        </View>
      ) : null}
      <View style={[styles.box, { backgroundColor: colors.sunken, borderRadius: shape.group }]}>
        {rows.map((row, index) => (
          <View key={row.key} style={index > 0 && [styles.line, { borderTopColor: colors.line }]}>
            {row}
          </View>
        ))}
      </View>
      {footer ? <Text style={[type.small, { paddingHorizontal: shape.rowPadding, color: colors.ink2 }]}>{footer}</Text> : null}
    </View>
  );
}

function Hint({ text, tone }: { text: string; tone?: Tone }) {
  const colors = useColors();
  return <Text style={[type.small, { color: tone === "danger" ? colors.danger : tone === "warn" ? colors.warn : colors.ink2 }]}>{text}</Text>;
}

interface RowText {
  label: string;
  hint?: string | null;
  tone?: Tone;
  /** Puts the row back to its default; shown only while it differs. */
  onReset?: (() => void) | null;
}

function Reset({ label, onReset }: { label: string; onReset: () => void }) {
  const colors = useColors();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`Reset ${label}`} onPress={onReset} hitSlop={12} style={styles.reset}>
      <Text style={[type.small, { color: colors.ink2 }]}>
        Changed · <Text style={{ color: colors.accent }}>Reset</Text>
      </Text>
    </Pressable>
  );
}

function Labels({ label, hint, tone, onReset }: RowText) {
  const colors = useColors();
  return (
    <View style={styles.labels}>
      <Text style={[type.body, { color: colors.ink }]}>{label}</Text>
      {hint ? <Hint text={hint} tone={tone} /> : null}
      {onReset ? <Reset label={label} onReset={onReset} /> : null}
    </View>
  );
}

/** A label with its control at the end. */
export function Row({ children, ...text }: RowText & { children?: ReactNode }) {
  return (
    <View style={[styles.row, useRowShape()]}>
      <Labels {...text} />
      {children}
    </View>
  );
}

function useRowShape() {
  const shape = useShape();
  return { minHeight: shape.row, paddingHorizontal: shape.rowPadding };
}

/** A label with its control on the line below, for controls that need the width. */
export function StackedRow({ children, label, hint, tone, onReset }: RowText & { children: ReactNode }) {
  const colors = useColors();
  const shape = useShape();
  return (
    <View style={[styles.stacked, { paddingHorizontal: shape.rowPadding }]}>
      <Text style={[type.body, { color: colors.ink }]}>{label}</Text>
      {children}
      {hint ? <Hint text={hint} tone={tone} /> : null}
      {onReset ? <Reset label={label} onReset={onReset} /> : null}
    </View>
  );
}

export function SwitchRow({
  value,
  onChange,
  disabled,
  ...text
}: RowText & { value: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  const colors = useColors();
  const { glass } = useLook();
  const real = useRealGlass();
  if (glass && real) {
    return (
      <Row {...text}>
        <GlassSwitch label={text.label} value={value} disabled={disabled} onChange={onChange} />
      </Row>
    );
  }
  return (
    <Row {...text}>
      <Switch
        accessibilityLabel={text.label}
        value={value}
        disabled={disabled}
        onValueChange={onChange}
        trackColor={{ true: colors.accent, false: colors.line }}
        thumbColor="#ffffff"
      />
    </Row>
  );
}

/** Shows the choice made; a tap lists the others. */
export function SelectRow<T extends string>({
  value,
  options,
  onChange,
  disabled,
  ...text
}: RowText & {
  value: T;
  options: ReadonlyArray<{ value: T; label: string; hint?: string }>;
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  const colors = useColors();
  const rowShape = useRowShape();
  const chosen = useRef<ViewInstance>(null);
  const [open, setOpen] = useState(false);
  const current = options.find((option) => option.value === value)?.label ?? value;
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${text.label}, ${current}`}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={() => {
          rememberAnchor(chosen.current);
          setOpen(true);
        }}
        style={({ pressed }) => [styles.row, rowShape, pressed && { backgroundColor: colors.fill }]}
      >
        <Labels {...text} />
        <View ref={chosen} collapsable={false}>
          <Text style={[type.body, { color: disabled ? colors.ink3 : colors.accent }]}>{current}</Text>
        </View>
      </Pressable>
      <Menu open={open} onClose={() => setOpen(false)}>
        <SheetHeading>{text.label}</SheetHeading>
        {options.map((option) => (
          <SheetRow
            key={option.value}
            label={option.label}
            hint={option.hint}
            checked={option.value === value}
            onPress={() => {
              setOpen(false);
              if (option.value !== value) onChange(option.value);
            }}
          />
        ))}
      </Menu>
    </>
  );
}

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string; disabled?: boolean }>;
  onChange: (value: T) => void;
}) {
  const colors = useColors();
  const shape = useShape();
  const { glass } = useLook();
  const real = useRealGlass();
  if (glass && real) return <GlassSegmented label={label} value={value} options={options} onChange={onChange} />;
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={[styles.segmented, { backgroundColor: colors.fill, borderRadius: shape.segment }]}>
      {options.map((option) => {
        const on = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{ checked: on, disabled: option.disabled }}
            disabled={option.disabled}
            onPress={() => onChange(option.value)}
            style={[styles.segment, { borderRadius: shape.segment - 2 }, on && { backgroundColor: colors.segment }]}
          >
            <Text numberOfLines={1} style={[type.label, { color: option.disabled ? colors.ink3 : colors.ink }]}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Liquid Glass: the options under a sliding lens (the PC's GlassTabs) that a finger can also drag along them. */
function GlassSegmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string; disabled?: boolean }>;
  onChange: (value: T) => void;
}) {
  const colors = useColors();
  const shape = useShape();
  const [spots, setSpots] = useState<Spot[]>([]);
  const index = Math.max(0, options.findIndex((option) => option.value === value));
  const lens = useSlidingLens({
    spots: spots.length === options.length ? spots : [],
    index,
    onPick: (at) => {
      const option = options[at];
      if (option && !option.disabled) onChange(option.value);
    },
  });
  const measured = spots.length === options.length && spots.every(Boolean);
  const words = (shown: boolean) =>
    options.map((option) => (
      <View key={option.value} style={[styles.segment, styles.word]}>
        <Text numberOfLines={1} style={[type.label, { color: option.disabled ? colors.ink3 : colors.ink, opacity: shown ? 1 : 0 }]}>
          {option.label}
        </Text>
      </View>
    ));
  return (
    <GestureDetector gesture={lens.drag}>
      <View accessibilityRole="radiogroup" accessibilityLabel={label} style={[styles.segmented, { borderRadius: shape.segment }]}>
        <Backdrop active style={[StyleSheet.absoluteFill, styles.segmented, { backgroundColor: colors.fill, borderRadius: shape.segment }]}>
          {words(true)}
        </Backdrop>
        {measured ? (
          <Animated.View style={[styles.lens, lens.lensStyle]} pointerEvents="none">
            <Glass lens radius={shape.segment - 2} {...lens.glass} style={StyleSheet.absoluteFill} />
          </Animated.View>
        ) : null}
        {measured ? (
          <Animated.View
            style={[styles.lens, styles.front, lens.frontStyle]}
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            <Text numberOfLines={1} style={[type.label, { color: colors.ink }]}>
              {(options[lens.resting] ?? options[index])?.label}
            </Text>
          </Animated.View>
        ) : null}
        {options.map((option, at) => {
          const on = option.value === value;
          return (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              accessibilityLabel={option.label}
              accessibilityState={{ checked: on, disabled: option.disabled }}
              disabled={option.disabled}
              onPress={() => onChange(option.value)}
              onLayout={(event) => {
                const { x, width } = event.nativeEvent.layout;
                setSpots((current) => {
                  const next = [...current];
                  next.length = options.length;
                  if (next[at]?.x === x && next[at]?.width === width) return current;
                  next[at] = { x, width };
                  return next;
                });
              }}
              style={[styles.segment, { borderRadius: shape.segment - 2 }]}
            >
              <Text numberOfLines={1} style={[type.label, { opacity: 0 }]}>
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </GestureDetector>
  );
}

/** A text field in a row. */
export function FieldRow({
  value,
  onChange,
  placeholder,
  keyboard,
  error,
  disabled,
  wide,
  onDone,
  ...text
}: RowText & {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  keyboard?: KeyboardTypeOptions;
  error?: string;
  disabled?: boolean;
  wide?: boolean;
  /** The field was left or its keyboard's done key pressed. */
  onDone?: () => void;
}) {
  const colors = useColors();
  const shape = useShape();
  const input = (
    <TextInput
      accessibilityLabel={text.label}
      value={value}
      onChangeText={onChange}
      onBlur={onDone}
      placeholder={placeholder}
      placeholderTextColor={colors.ink3}
      keyboardType={keyboard}
      autoCapitalize="none"
      autoCorrect={false}
      editable={!disabled}
      style={[
        type.body,
        styles.input,
        wide ? styles.wide : styles.narrow,
        { backgroundColor: colors.paper, color: disabled ? colors.ink3 : colors.ink, borderRadius: shape.input },
      ]}
    />
  );
  const shown = { ...text, hint: error ?? text.hint, tone: error ? ("danger" as const) : text.tone };
  return wide ? <StackedRow {...shown}>{input}</StackedRow> : <Row {...shown}>{input}</Row>;
}

/** A field that is saved when it is left, not at every letter. */
export function CommitRow({ value, onCommit, ...rest }: Omit<Parameters<typeof FieldRow>[0], "onChange" | "onDone"> & { onCommit: (value: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <FieldRow
      {...rest}
      value={draft}
      onChange={setDraft}
      onDone={() => {
        if (draft !== value) onCommit(draft);
      }}
    />
  );
}

/** A row that opens to show more rows under it. */
export function Disclosure({ label, summary, children }: { label: string; summary?: string; children: ReactNode }) {
  const colors = useColors();
  const rowShape = useRowShape();
  const [open, setOpen] = useState(false);
  const rows = Children.toArray(children).filter(isValidElement);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={summary ? `${label}, ${summary}` : label}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={({ pressed }) => [styles.row, rowShape, pressed && { backgroundColor: colors.fill }]}
      >
        <Text style={[type.body, styles.labels, { color: colors.ink }]}>{label}</Text>
        {summary ? <Text style={[type.small, { color: colors.ink2 }]}>{summary}</Text> : null}
        <View style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}>
          <ChevronIcon color={colors.ink2} size={16} />
        </View>
      </Pressable>
      {open
        ? rows.map((row) => (
            <View key={row.key} style={[styles.line, { borderTopColor: colors.line }]}>
              {row}
            </View>
          ))
        : null}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: 6 },
  heading: { flexDirection: "row", alignItems: "center", gap: space.medium },
  title: { fontWeight: "600" },
  status: { flex: 1, textAlign: "right" },
  box: { overflow: "hidden" },
  line: { borderTopWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: "row", alignItems: "center", gap: space.medium, paddingVertical: 8 },
  stacked: { gap: 6, paddingVertical: 10 },
  labels: { flex: 1 },
  reset: { alignSelf: "flex-start" },
  segmented: { flexDirection: "row", padding: 2 },
  segment: { minHeight: TOUCH - 8, minWidth: TOUCH, paddingHorizontal: 12, alignItems: "center", justifyContent: "center" },
  word: { flexGrow: 0 },
  lens: { position: "absolute", left: 0, top: 2, bottom: 2 },
  front: { alignItems: "center", justifyContent: "center" },
  input: { minHeight: TOUCH, paddingHorizontal: 10 },
  wide: { alignSelf: "stretch" },
  narrow: { width: 120 },
});
