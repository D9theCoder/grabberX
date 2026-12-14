import { Children, createContext, isValidElement, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Pressable, processColor, StyleSheet, Switch, View } from "react-native";
import type { KeyboardTypeOptions } from "react-native";
import { GlassTrackView } from "../../modules/liquid-glass";
import { titleCase } from "../core/look";
import { MenuAnchor, rememberAnchor, useAnchorBody } from "./anchor";
import { Backdrop, throughColor, TrackLens, useRealGlass } from "./glass";
import { GlassSwitch } from "./glass-switch";
import { ChevronIcon } from "./icons";
import { useLook } from "./look";
import { Menu } from "./overlays";
import { PromptSheet, SheetHeading, SheetRow } from "./overlays";
import { space, TOUCH, type, useColors, useShape } from "./theme";
import { Text, TextInput } from "./text";

export type Tone = "quiet" | "warn" | "danger";

// The box must not clip, or it would cut the glass lens that reaches past a control. So a row that fills itself
// while pressed rounds the corners it sits in.
const Edges = createContext({ top: 0, bottom: 0 });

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
      <View style={{ backgroundColor: colors.sunken, borderRadius: shape.group }}>
        {rows.map((row, index) => (
          <Edges.Provider key={row.key} value={{ top: index === 0 ? shape.group : 0, bottom: index === rows.length - 1 ? shape.group : 0 }}>
            <View style={index > 0 && [styles.line, { borderTopColor: colors.line }]}>{row}</View>
          </Edges.Provider>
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
  const { top, bottom } = useContext(Edges);
  return {
    minHeight: shape.row,
    paddingHorizontal: shape.rowPadding,
    borderTopLeftRadius: top,
    borderTopRightRadius: top,
    borderBottomLeftRadius: bottom,
    borderBottomRightRadius: bottom,
  };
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
  const chosen = useAnchorBody();
  const [open, setOpen] = useState(false);
  const current = options.find((option) => option.value === value)?.label ?? value;
  const shown = <Text style={[type.body, { color: disabled ? colors.ink3 : colors.accent }]}>{current}</Text>;
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${text.label}, ${current}`}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={() => {
          rememberAnchor(null, chosen);
          setOpen(true);
        }}
        style={({ pressed }) => [styles.row, rowShape, pressed && { backgroundColor: colors.fill }]}
      >
        <Labels {...text} />
        <MenuAnchor body={chosen} label={shown}>
          {shown}
        </MenuAnchor>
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

/**
 * Text too long for a field in its row, like a line of JSON: the row shows its start, and a tap edits all of it in a
 * sheet from the bottom of the screen, where a thumb and the keyboard are.
 */
export function SheetFieldRow({
  value,
  empty,
  title,
  placeholder,
  note,
  validate,
  onCommit,
  disabled,
  ...text
}: RowText & {
  value: string;
  /** What the row says while there is nothing. */
  empty: string;
  title: string;
  placeholder?: string;
  /** Under the field in the sheet. */
  note?: string;
  validate?: (value: string) => string | null;
  onCommit: (value: string) => void;
  disabled?: boolean;
}) {
  const colors = useColors();
  const rowShape = useRowShape();
  const [open, setOpen] = useState(false);
  const shown = value.trim() === "" ? empty : value.replace(/\s+/g, " ");
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${text.label}, ${shown}`}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={() => setOpen(true)}
        style={({ pressed }) => [styles.row, rowShape, pressed && { backgroundColor: colors.fill }]}
      >
        <Labels {...text} />
        <Text numberOfLines={1} style={[type.body, styles.summary, { color: value.trim() === "" ? colors.ink2 : disabled ? colors.ink3 : colors.accent }]}>
          {shown}
        </Text>
        <ChevronIcon color={colors.ink3} size={16} />
      </Pressable>
      {open ? (
        <PromptSheet
          open
          onClose={() => setOpen(false)}
          title={title}
          label={text.label}
          initial={value}
          action="Save"
          hint={note}
          placeholder={placeholder}
          multiline
          allowEmpty
          validate={validate}
          onSubmit={onCommit}
        />
      ) : null}
    </>
  );
}

export interface SegmentOption<T> {
  value: T;
  label: string;
  /** What a screen reader says, when the label is too short on its own. */
  spoken?: string;
  /** Drawn in place of the label. */
  icon?: (color: string) => ReactNode;
  disabled?: boolean;
}

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  dense,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<SegmentOption<T>>;
  onChange: (value: T) => void;
  /** Narrower options, for icons that share a row with another group. */
  dense?: boolean;
}) {
  const colors = useColors();
  const shape = useShape();
  const { glass } = useLook();
  const real = useRealGlass();
  const segment = [styles.segment, dense && styles.dense];
  if (glass && real) return <GlassSegmented label={label} value={value} options={options} onChange={onChange} dense={dense} />;
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={[styles.segmented, { backgroundColor: colors.fill, borderRadius: shape.segment }]}>
      {options.map((option) => {
        const on = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityLabel={option.spoken ?? option.label}
            accessibilityState={{ checked: on, disabled: option.disabled }}
            disabled={option.disabled}
            onPress={() => onChange(option.value)}
            style={[segment, { borderRadius: shape.segment - 2 }, on && { backgroundColor: colors.segment }]}
          >
            {segmentFace(option, option.disabled ? colors.ink3 : colors.ink)}
          </Pressable>
        );
      })}
    </View>
  );
}

const segmentFace = (option: SegmentOption<string>, color: string) =>
  option.icon ? (
    option.icon(color)
  ) : (
    <Text numberOfLines={1} style={[type.label, { color }]}>
      {option.label}
    </Text>
  );

/** Liquid Glass: the options under a sliding lens (the PC's GlassTabs) that a finger can also drag along them. */
function GlassSegmented<T extends string>({
  label,
  value,
  options,
  onChange,
  dense,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<SegmentOption<T>>;
  onChange: (value: T) => void;
  dense?: boolean;
}) {
  // The lens is placed by where the pressable options are laid out, so the copies it looks at must be laid out alike.
  const segment = [styles.segment, dense && styles.dense];
  const colors = useColors();
  const shape = useShape();
  const { still } = useLook();
  const [spots, setSpots] = useState<number[]>([]);
  const [height, setHeight] = useState(0);
  const index = Math.max(0, options.findIndex((option) => option.value === value));
  const measured = spots.length === 2 * options.length && !spots.includes(undefined as unknown as number) && height > 0;
  // What the lens looks at beneath it, and what lies on its frosted pill: the same words, in other colours.
  const copies = (color: (disabled: boolean) => string, ghost: "back" | "front") => (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Backdrop active ghost={ghost} style={[StyleSheet.absoluteFill, styles.words]}>
        {options.map((option) => (
          <View key={option.value} style={segment}>
            {segmentFace(option, color(Boolean(option.disabled)))}
          </View>
        ))}
      </Backdrop>
    </View>
  );
  const through = throughColor(colors.ink2, colors.ink, colors.fill, colors.sunken);
  const words = options.map((option, at) => (
    <Pressable
      key={option.value}
      accessibilityRole="radio"
      accessibilityLabel={option.spoken ?? option.label}
      accessibilityState={{ checked: option.value === value, disabled: option.disabled }}
      disabled={option.disabled}
      onPress={() => onChange(option.value)}
      onLayout={(event) => {
        const { x, width, height } = event.nativeEvent.layout;
        setHeight(height);
        setSpots((current) => {
          const next = current.slice(0, 2 * options.length);
          next.length = 2 * options.length;
          if (next[2 * at] === x && next[2 * at + 1] === width) return current;
          next[2 * at] = x;
          next[2 * at + 1] = width;
          return next;
        });
      }}
      style={[segment, { borderRadius: shape.segment - 2 }]}
    >
      {segmentFace(option, option.disabled ? colors.ink3 : colors.ink2)}
    </Pressable>
  ));
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={[styles.segmented, { backgroundColor: colors.fill, borderRadius: shape.segment }]}>
      {GlassTrackView ? (
        <GlassTrackView
          style={styles.words}
          spots={measured ? spots : []}
          index={index}
          optionTop={0}
          optionHeight={height}
          pillRadius={shape.segment - 2}
          highlight={processColor(colors.segment) as number}
          under={processColor(colors.sunken) as number}
          fill={processColor(colors.fill) as number}
          fillRadius={shape.segment}
          fillOutset={2}
          still={still}
          onPick={(event) => {
            const option = options[event.nativeEvent.index];
            if (option && !option.disabled) onChange(option.value);
          }}
        >
          <View style={styles.words}>{words}</View>
          {copies((disabled) => (disabled ? colors.ink3 : through), "back")}
          {copies((disabled) => (disabled ? colors.ink3 : colors.ink), "front")}
          <TrackLens color={colors.segment} />
        </GlassTrackView>
      ) : (
        words
      )}
    </View>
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
  const { bottom } = useContext(Edges);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={summary ? `${label}, ${summary}` : label}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={({ pressed }) => [styles.row, rowShape, open && styles.opened, pressed && { backgroundColor: colors.fill }]}
      >
        <Text style={[type.body, styles.labels, { color: colors.ink }]}>{label}</Text>
        {summary ? <Text style={[type.small, { color: colors.ink2 }]}>{summary}</Text> : null}
        <View style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}>
          <ChevronIcon color={colors.ink2} size={16} />
        </View>
      </Pressable>
      {open
        ? rows.map((row, index) => (
            <Edges.Provider key={row.key} value={{ top: 0, bottom: index === rows.length - 1 ? bottom : 0 }}>
              <View style={[styles.line, { borderTopColor: colors.line }]}>{row}</View>
            </Edges.Provider>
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
  opened: { borderBottomLeftRadius: 0, borderBottomRightRadius: 0 },
  line: { borderTopWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: "row", alignItems: "center", gap: space.medium, paddingVertical: 8 },
  stacked: { gap: 6, paddingVertical: 10 },
  labels: { flex: 1 },
  summary: { maxWidth: "45%", flexShrink: 1 },
  reset: { alignSelf: "flex-start" },
  segmented: { flexDirection: "row", padding: 2 },
  segment: { minHeight: TOUCH - 8, minWidth: TOUCH, paddingHorizontal: 12, alignItems: "center", justifyContent: "center" },
  dense: { minWidth: TOUCH - 4, paddingHorizontal: 8 },
  words: { flexDirection: "row" },
  input: { minHeight: TOUCH, paddingHorizontal: 10 },
  wide: { alignSelf: "stretch" },
  narrow: { width: 120 },
});
