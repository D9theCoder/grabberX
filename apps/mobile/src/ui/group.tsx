import { Children, createContext, isValidElement, use, useContext, useEffect, useMemo, useState } from "react";
import type { ComponentType, ReactNode } from "react";
import { Pressable, processColor, StyleSheet, Switch, useColorScheme, View } from "react-native";
import type { GestureResponderEvent, KeyboardTypeOptions, PressableProps, StyleProp, ViewStyle } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import type { SharedValue } from "react-native-reanimated";
import { GlassTrackView } from "../../modules/liquid-glass";
import { AT_ONCE_CHOICES, atOnceIndex } from "@grabberx/shared/lib/at-once";
import { PIECE_GAP, rowCorners } from "../core/expressive";
import type { Corners } from "../core/expressive";
import { titleCase } from "../core/look";
import { withAlpha } from "../core/material-color";
import { MenuAnchor, rememberAnchor, useAnchorBody } from "./anchor";
import { GlassItem, InGroup, InToolbar, PILL_HEIGHT, PillBody, useFieldFill } from "./controls";
import { Backdrop, Glass, throughColor, TrackLens, useHybrid, useRealGlass } from "./glass";
import { GlassSwitch } from "./glass-switch";
import { ChevronIcon, DropDownIcon, InfoIcon, UpDownIcon } from "./icons";
import type { IconProps } from "./icons";
import { usePressedInto } from "./lens-track";
import { PressGround } from "./motion";
import { useLook } from "./look";
import { MaterialSegmented, MaterialSwitch, ripple, usePress } from "./material";
import { Menu } from "./overlays";
import { PromptSheet, SheetHeading, SheetRow } from "./overlays";
import { Slider } from "./slider";
import type { SliderProps } from "./plain-slider";
import { MATERIAL_ROW_CORNER, MATERIAL_ROW_PRESSED, SEEN, space, TOUCH, type, useColors, useMaterial, useShape } from "./theme";
import { Text, TextInput } from "./text";

export type Tone = "quiet" | "warn" | "danger";

// The box must not clip, or it would cut the glass lens that reaches past a control. So a row that fills itself
// while pressed rounds the corners it sits in.
const Edges = createContext({ top: 0, bottom: 0 });

/** In Material, the finger on a row's own piece of its group, for the piece to round its corners. */
const PiecePress = createContext<Omit<ReturnType<typeof usePress>, "press"> | null>(null);
const NO_EDGES = { top: 0, bottom: 0 };

/** One row of a Material group: a piece with small corners towards its neighbours, which get rounder while it is pressed. */
function Piece({ corners, children }: { corners: Corners; children: ReactNode }) {
  const colors = useColors();
  const { press, onPressIn, onPressOut } = usePress();
  const finger = useMemo(() => ({ onPressIn, onPressOut }), []);
  const { topLeft: top, bottomLeft: bottom } = corners;
  const shape = useAnimatedStyle(() => pieceShape(top, bottom, press), [top, bottom]);
  return (
    <Animated.View style={[styles.piece, { backgroundColor: colors.sunken }, shape]}>
      <PiecePress value={finger}>
        <Edges.Provider value={NO_EDGES}>{children}</Edges.Provider>
      </PiecePress>
    </Animated.View>
  );
}

function pieceShape(top: number, bottom: number, press: SharedValue<number>) {
  "worklet";
  const over = top + Math.max(0, MATERIAL_ROW_PRESSED - top) * press.value;
  const under = bottom + Math.max(0, MATERIAL_ROW_PRESSED - bottom) * press.value;
  return { borderTopLeftRadius: over, borderTopRightRadius: over, borderBottomLeftRadius: under, borderBottomRightRadius: under };
}

/** Rows in one rounded box. `status` sits at the end of the title's line, which is there with or without it. */
export function Group({
  title,
  status,
  footer,
  info,
  children,
}: {
  title?: string;
  status?: { text: string; danger?: boolean } | null;
  /** What has to be seen. What only explains goes in `info`. */
  footer?: string;
  /** Background, behind an ⓘ beside the title. */
  info?: string;
  children: ReactNode;
}) {
  const colors = useColors();
  const shape = useShape();
  const { glass, material } = useLook();
  const headingColor = useHeadingColor();
  const [told, setTold] = useState(false);
  const rows = Children.toArray(children).filter(isValidElement);
  return (
    <View style={styles.group}>
      {title ? (
        <View style={[styles.heading, { paddingHorizontal: shape.rowPadding }]}>
          {/* Material's list subheader is in primary. */}
          <Text accessibilityRole="header" style={[type.label, styles.title, { color: headingColor }]}>
            {glass ? titleCase(title) : title}
          </Text>
          {info ? <InfoButton about={title} open={told} onPress={() => setTold(!told)} /> : null}
          <Text accessibilityLiveRegion="polite" numberOfLines={2} style={[type.small, styles.status, { color: status?.danger ? colors.danger : colors.ink2 }]}>
            {status?.text ?? ""}
          </Text>
        </View>
      ) : null}
      {info && told ? <Text style={[type.small, { paddingHorizontal: shape.rowPadding, color: colors.ink2 }]}>{info}</Text> : null}
      {material ? (
        // Android's own settings: each row its own rounded piece of the group, a small gap between them.
        <View style={styles.pieces}>
          {rows.map((row, index) => (
            <Piece key={row.key} corners={rowCorners(index, rows.length, shape.group, MATERIAL_ROW_CORNER)}>
              {row}
            </Piece>
          ))}
        </View>
      ) : (
        <InGroup value>
          <View style={{ backgroundColor: colors.sunken, borderRadius: shape.group }}>
            {rows.map((row, index) => (
              <Edges.Provider key={row.key} value={{ top: index === 0 ? shape.group : 0, bottom: index === rows.length - 1 ? shape.group : 0 }}>
                <View style={index > 0 && [styles.line, { borderTopColor: colors.line }]}>{row}</View>
              </Edges.Provider>
            ))}
          </View>
        </InGroup>
      )}
      {footer ? <Text style={[type.small, { paddingHorizontal: shape.rowPadding, color: colors.ink2 }]}>{footer}</Text> : null}
    </View>
  );
}

function Hint({ text, tone }: { text: string; tone?: Tone }) {
  const colors = useColors();
  return <Text style={[type.small, { color: tone === "danger" ? colors.danger : tone === "warn" ? colors.warn : colors.ink2 }]}>{text}</Text>;
}

/** Shows or hides what explains a setting, under its name. */
function InfoButton({ about, open, onPress }: { about: string; open: boolean; onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`About ${about}`} accessibilityState={{ expanded: open }} hitSlop={14} onPress={onPress} style={styles.info}>
      <InfoIcon color={open ? colors.accent : colors.ink2} size={18} />
    </Pressable>
  );
}

interface RowText {
  label: string;
  hint?: string | null;
  /** Background, behind an ⓘ beside the label. */
  info?: string;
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

function Labels({ label, hint, info, tone, onReset, place = "alone" }: RowText & { place?: "alone" | "beside" | "above" }) {
  const colors = useColors();
  const [told, setTold] = useState(false);
  const name = <Text style={[type.body, info !== undefined && styles.word, { color: colors.ink }]}>{label}</Text>;
  return (
    <View style={place === "beside" ? styles.besideControl : place === "alone" ? styles.labels : null}>
      {info ? (
        <View style={styles.named}>
          {name}
          <InfoButton about={label} open={told} onPress={() => setTold(!told)} />
        </View>
      ) : (
        name
      )}
      {info && told ? <Hint text={info} /> : null}
      {hint ? <Hint text={hint} tone={tone} /> : null}
      {onReset ? <Reset label={label} onReset={onReset} /> : null}
    </View>
  );
}

/**
 * A label with its control at the end; one that would take over 40% of the row goes on a line of its own under the words. With `onPress` the row opens something, and a control beside it
 * still has its own press.
 */
export function Row({ children, onPress, ...text }: RowText & { children?: ReactNode; onPress?: () => void }) {
  const colors = useColors();
  const { material } = useLook();
  const shape = useRowShape();
  if (onPress && !children) {
    return (
      <PressRow accessibilityLabel={spoken(text)} onPress={onPress}>
        <Labels {...text} />
        <ChevronIcon color={colors.ink3} size={16} />
      </PressRow>
    );
  }
  return (
    <View style={[styles.row, !onPress && children ? styles.wraps : null, shape]}>
      {onPress ? (
        <PressGround
          ground={material ? "transparent" : colors.pressed}
          accessibilityRole="button"
          accessibilityLabel={spoken(text)}
          android_ripple={material ? ripple(colors.ink, true) : undefined}
          onPress={onPress}
          style={styles.opens}
        >
          <Labels {...text} />
          <ChevronIcon color={colors.ink3} size={16} />
        </PressGround>
      ) : (
        <Labels {...text} place={children ? "beside" : "alone"} />
      )}
      {children}
    </View>
  );
}

const spoken = ({ label, hint }: RowText) => (hint ? `${label}, ${hint}` : label);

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

/** A row that is itself the button. */
function PressRow({ style, children, ...props }: Omit<PressableProps, "style" | "children"> & { style?: StyleProp<ViewStyle>; children?: ReactNode }) {
  const colors = useColors();
  const rowShape = useRowShape();
  const { material } = useLook();
  const piece = use(PiecePress);
  if (material) {
    const finger = (feel: (() => void) | undefined, own: PressableProps["onPressIn"]) => (event: GestureResponderEvent) => {
      feel?.();
      own?.(event);
    };
    return (
      <Pressable
        accessibilityRole="button"
        android_ripple={ripple(colors.ink)}
        {...props}
        onPressIn={finger(piece?.onPressIn, props.onPressIn)}
        onPressOut={finger(piece?.onPressOut, props.onPressOut)}
        style={[styles.row, rowShape, style]}
      >
        {children}
      </Pressable>
    );
  }
  return (
    <PressGround ground={colors.pressed} accessibilityRole="button" {...props} style={[styles.row, rowShape, style]}>
      {children}
    </PressGround>
  );
}

/** A row that leads to a page of its own: what it is, how it stands now, and the way in. */
export function PageRow({ icon: Icon, label, value, onPress }: { icon?: ComponentType<IconProps>; label: string; value: string; onPress: () => void }) {
  const colors = useColors();
  return (
    <PressRow accessibilityLabel={value ? `${label}, ${value}` : label} onPress={onPress}>
      {Icon ? <Icon color={colors.ink2} size={22} /> : null}
      <Text numberOfLines={1} style={[type.body, { color: colors.ink }]}>
        {label}
      </Text>
      <Text numberOfLines={1} style={[type.body, styles.present, { color: colors.ink2 }]}>
        {value}
      </Text>
      <ChevronIcon color={colors.ink3} size={16} />
    </PressRow>
  );
}

/** A label with its control on the line below, for controls that need the width. */
export function StackedRow({ children, ...text }: RowText & { children: ReactNode }) {
  const shape = useShape();
  return (
    <View style={[styles.stacked, { paddingHorizontal: shape.rowPadding }]}>
      <Labels {...text} place="above" />
      {children}
    </View>
  );
}

export function SliderRow({
  label,
  hint,
  tone,
  onReset,
  text,
  ...slider
}: RowText & Omit<SliderProps, "label" | "valueText" | "stage"> & {
  /** The value as it is written, beside the label. */
  text: string;
}) {
  const colors = useColors();
  const shape = useShape();
  return (
    <View style={[styles.sliderRow, { paddingHorizontal: shape.rowPadding }]}>
      <View style={styles.sliderHeading}>
        <Text style={[type.body, { color: colors.ink }]}>{label}</Text>
        <Text style={[type.small, styles.sliderValue, { color: colors.ink2 }]}>{text}</Text>
      </View>
      <Slider label={label} valueText={text} {...slider} />
      {hint ? <Hint text={hint} tone={tone} /> : null}
      {onReset ? <Reset label={label} onReset={onReset} /> : null}
    </View>
  );
}

/** How many of something go on at once, up to 128. Only what the finger lets go at is passed on. */
export function AtOnceRow({
  value,
  choices = AT_ONCE_CHOICES,
  onChange,
  ...row
}: RowText & { value: number; choices?: readonly number[]; disabled?: boolean; onChange: (value: number) => void }) {
  const [held, setHeld] = useState<number | null>(null);
  return (
    <SliderRow
      {...row}
      text={String(held === null ? value : choices[held])}
      max={choices.length - 1}
      value={held ?? atOnceIndex(value, choices)}
      onChange={setHeld}
      onDone={(index) => {
        setHeld(null);
        onChange(choices[index]!);
      }}
    />
  );
}

export function SwitchRow({
  value,
  onChange,
  disabled,
  ...text
}: RowText & { value: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  const colors = useColors();
  const { glass, material } = useLook();
  const real = useRealGlass();
  if (material) {
    // The whole row turns the switch, as Android's settings do.
    return (
      <PressRow accessibilityRole="switch" accessibilityState={{ checked: value, disabled }} accessibilityLabel={text.label} disabled={disabled} onPress={() => onChange(!value)}>
        <Labels {...text} />
        <View importantForAccessibility="no-hide-descendants">
          <MaterialSwitch label={text.label} value={value} disabled={disabled} onChange={onChange} />
        </View>
      </PressRow>
    );
  }
  return (
    <Row {...text}>
      {glass && real ? (
        <GlassSwitch label={text.label} value={value} disabled={disabled} onChange={onChange} />
      ) : (
        <Switch
          style={disabled && styles.offSwitch}
          accessibilityLabel={text.label}
          value={value}
          disabled={disabled}
          onValueChange={onChange}
          trackColor={{ true: colors.accent, false: colors.switchOff }}
          thumbColor="#ffffff"
        />
      )}
    </Row>
  );
}

/** SelectRow's value on its own in Liquid Glass, for a choice that heads a list: one of the screen's tools, and so of glass. Its owner shows the menu it grows into. */
export function SelectPill({ value, accessibilityLabel, disabled, onPress }: { value: string; accessibilityLabel: string; disabled?: boolean; onPress: () => void }) {
  const colors = useColors();
  const chosen = useAnchorBody();
  const ink = disabled ? colors.ink3 : colors.ink;
  const shown = (
    <View style={[styles.picker, styles.glassPicker, styles.tallPicker]}>
      <Text numberOfLines={1} style={[type.label, styles.word, styles.glassWord, { color: ink }]}>
        {value}
      </Text>
      <View style={styles.arrows}>
        <UpDownIcon color={ink} size={16} />
      </View>
    </View>
  );
  return (
    <GlassItem
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => {
        rememberAnchor(null, chosen);
        onPress();
      }}
      style={styles.pickerTarget}
    >
      <MenuAnchor body={chosen}>
        <Glass control radius={SEEN / 2}>
          {shown}
        </Glass>
      </MenuAnchor>
    </GlassItem>
  );
}

/** The colour of a heading over a list: the accent in Material, as over its groups. */
export function useHeadingColor() {
  const colors = useColors();
  return useLook().material ? colors.accent : colors.ink;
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
  const { glass, material } = useLook();
  const chosen = useAnchorBody();
  const [open, setOpen] = useState(false);
  const current = options.find((option) => option.value === value)?.label ?? value;
  const m = useMaterial();
  const ink = material ? (disabled ? colors.ink3 : m.onSecondaryContainer) : disabled ? colors.ink3 : glass ? colors.ink : colors.accent;
  // The PC's GlassPicker in Liquid Glass, a painted capsule whose menu of glass comes out of it,
  // Material's tonal button with a menu's arrow, and Classic's blue value.
  const shown = (
    <View style={[styles.picker, material ? styles.tonalPicker : glass && styles.glassPicker]}>
      <Text style={[glass || material ? type.label : type.body, styles.word, glass && styles.glassWord, { color: ink }]}>{current}</Text>
      {material ? (
        <DropDownIcon filled color={ink} size={18} />
      ) : (
        <View style={styles.arrows}>
          <UpDownIcon color={ink} size={16} />
        </View>
      )}
    </View>
  );
  return (
    <>
      <PressRow
        accessibilityLabel={`${text.label}, ${current}`}
        accessibilityState={{ disabled }}
        disabled={disabled}
        style={styles.wraps}
        onPress={() => {
          rememberAnchor(null, chosen);
          setOpen(true);
        }}
      >
        <Labels {...text} place="beside" />
        <View style={styles.value}>
          <MenuAnchor body={chosen} painted>
            {material ? (
              <View style={[styles.tonal, { backgroundColor: disabled ? withAlpha(m.onSurface, 0.12) : m.secondaryContainer }]}>{shown}</View>
            ) : glass ? (
              <PillBody>{shown}</PillBody>
            ) : (
              shown
            )}
          </MenuAnchor>
        </View>
      </PressRow>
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
  const { glass, material } = useLook();
  const [open, setOpen] = useState(false);
  const shown = value.trim() === "" ? empty : value.replace(/\s+/g, " ");
  return (
    <>
      <PressRow
        accessibilityLabel={`${text.label}, ${shown}`}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={() => setOpen(true)}
      >
        <Labels {...text} />
        {glass ? (
          <PillBody style={[styles.summary, styles.picker, styles.glassPicker]}>
            <Text numberOfLines={1} style={[type.label, styles.word, styles.glassWord, { color: disabled ? colors.ink3 : value.trim() === "" ? colors.ink2 : colors.ink }]}>
              {shown}
            </Text>
            <View style={styles.arrows}>
              <ChevronIcon color={disabled ? colors.ink3 : colors.ink} size={16} />
            </View>
          </PillBody>
        ) : (
          <>
            <Text numberOfLines={1} style={[type.body, styles.summary, { color: value.trim() === "" || material ? colors.ink2 : disabled ? colors.ink3 : colors.accent }]}>
              {shown}
            </Text>
            <ChevronIcon color={colors.ink3} size={16} />
          </>
        )}
      </PressRow>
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
  stretch,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<SegmentOption<T>>;
  onChange: (value: T) => void;
  /** Narrower options, for icons that share a row with another group. */
  dense?: boolean;
  /** On a line of its own: Material fills the width, the options sharing it. */
  stretch?: boolean;
}) {
  const colors = useColors();
  const shape = useShape();
  const { glass, material } = useLook();
  const real = useRealGlass();
  const segment = [styles.segment, dense && styles.dense];
  if (material) return <MaterialSegmented label={label} value={value} options={options} onChange={onChange} dense={dense} stretch={stretch} />;
  // On a line of its own (`stretch`), the other looks keep their natural width, at the start.
  if (glass && real) {
    const control = <GlassSegmented label={label} value={value} options={options} onChange={onChange} dense={dense} />;
    return stretch ? <View style={styles.start}>{control}</View> : control;
  }
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={[styles.segmented, { backgroundColor: colors.fill, borderRadius: shape.segment }, stretch && styles.start]}>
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

const segmentFace = (option: SegmentOption<string>, color: string, glass = false) =>
  option.icon ? (
    option.icon(color)
  ) : (
    <Text numberOfLines={1} style={[type.label, glass && styles.glassSegmentWord, { color }]}>
      {option.label}
    </Text>
  );

/** An option of a segmented control, and the space around them in Liquid Glass (`p-1` in glass-tabs.tsx). */
const SEGMENT_HEIGHT = SEEN - 8;
const SEGMENT_INSET = 4;
const SEGMENT_RADIUS = SEGMENT_HEIGHT / 2 + SEGMENT_INSET;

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
  // In a floating toolbar the track is glass; on a page or in a sheet it is painted, in every type of glass.
  const floating = use(InToolbar);
  const hybrid = useHybrid() && floating;
  const pressed = usePressedInto();
  const flat = useColorScheme() === "dark" ? "#404040" : colors.segment;
  // Floating tracks sit on a glass capsule in all glass types, so their resting pill is a translucent shade rather than
  // opaque white (which vanishes on a white page in Liquid mode). Painted tracks keep the solid white/grey pill.
  const pill = floating ? pressed : flat;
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
            {segmentFace(option, color(Boolean(option.disabled)), true)}
          </View>
        ))}
      </Backdrop>
    </View>
  );
  const ground = use(InGroup) ? colors.sunken : colors.paper;
  // Hybrid tells the chosen option by the shade beneath it, so every word has the whole of the text colour.
  // Liquid floating tracks show both the shade and full ink on the chosen option.
  const word = hybrid ? colors.ink : colors.ink2;
  const through = throughColor(word, colors.ink, colors.fill, ground);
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
      style={[segment, styles.glassSegment]}
    >
      {segmentFace(option, option.disabled ? colors.ink3 : floating && option.value === value ? colors.ink : word, true)}
    </Pressable>
  ));
  const track = (
    <>
      {GlassTrackView ? (
        <GlassTrackView
          style={styles.words}
          spots={measured ? spots : []}
          index={index}
          optionTop={0}
          optionHeight={height}
          highlight={processColor(pill) as number}
          overGlass={floating}
          {...(floating
            ? null
            : {
                under: processColor(ground) as number,
                fill: processColor(colors.fill) as number,
                fillRadius: SEGMENT_RADIUS,
                fillOutset: SEGMENT_INSET,
              })}
          still={still}
          onPick={(event) => {
            const option = options[event.nativeEvent.index];
            if (option && !option.disabled) onChange(option.value);
          }}
        >
          <View style={styles.words}>{words}</View>
          {copies((disabled) => (disabled ? colors.ink3 : through), "back")}
          {floating ? null : copies((disabled) => (disabled ? colors.ink3 : colors.ink), "front")}
          <TrackLens color={pill} overGlass={floating} />
        </GlassTrackView>
      ) : (
        words
      )}
    </>
  );
  const group = { accessibilityRole: "radiogroup", accessibilityLabel: label } as const;
  if (floating) {
    return (
      <Glass {...group} radius={SEGMENT_RADIUS} style={[styles.segmented, styles.glassSegmented]}>
        {track}
      </Glass>
    );
  }
  return (
    <View {...group} style={[styles.segmented, styles.glassSegmented, { backgroundColor: colors.fill }]}>
      {track}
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
  const { glass, material } = useLook();
  const m = useMaterial();
  const [focused, setFocused] = useState(false);
  const painted = useFieldFill();
  const width = wide ? styles.wide : styles.narrow;
  const field = (
    <TextInput
      accessibilityLabel={text.label}
      value={value}
      onChangeText={onChange}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        onDone?.();
      }}
      placeholder={placeholder}
      placeholderTextColor={colors.ink2}
      keyboardType={keyboard}
      autoCapitalize="none"
      autoCorrect={false}
      editable={!disabled}
      style={[
        type.body,
        styles.input,
        width,
        { backgroundColor: colors.paper, color: disabled ? colors.ink3 : colors.ink, borderRadius: shape.input },
        // The PC's fields are capsules in Liquid Glass.
        glass && [painted, styles.glassInput, error && { borderColor: colors.danger }],
        // Material's outlined text field: a 1 dp outline, 2 dp in primary while typed in, red with an error.
        material && { backgroundColor: "transparent", borderWidth: focused ? 2 : 1, borderColor: error ? colors.danger : focused ? colors.accent : m.outline },
      ]}
    />
  );
  const shown = { ...text, hint: error ?? text.hint, tone: error ? ("danger" as const) : text.tone };
  return wide ? <StackedRow {...shown}>{field}</StackedRow> : <Row {...shown}>{field}</Row>;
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
  const { material } = useLook();
  const [open, setOpen] = useState(false);
  const rows = Children.toArray(children).filter(isValidElement);
  const { bottom } = useContext(Edges);
  return (
    <View>
      <PressRow
        accessibilityLabel={summary ? `${label}, ${summary}` : label}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={open && styles.opened}
      >
        <Text style={[type.body, styles.labels, { color: colors.ink }]}>{label}</Text>
        {summary ? <Text style={[type.small, { color: colors.ink2 }]}>{summary}</Text> : null}
        <View style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}>
          <ChevronIcon color={colors.ink2} size={16} />
        </View>
      </PressRow>
      {open
        ? rows.map((row, index) => (
            <Edges.Provider key={row.key} value={{ top: 0, bottom: index === rows.length - 1 ? bottom : 0 }}>
              {/* Material's rows are parted by the page showing through, inside one too. */}
              <View style={material ? { borderTopWidth: PIECE_GAP, borderTopColor: colors.paper } : [styles.line, { borderTopColor: colors.line }]}>{row}</View>
            </Edges.Provider>
          ))
        : null}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: 6 },
  pieces: { gap: PIECE_GAP },
  piece: { overflow: "hidden" },
  heading: { flexDirection: "row", alignItems: "center", gap: space.medium },
  title: { fontWeight: "600" },
  status: { flex: 1, textAlign: "right" },
  opens: { flex: 1, flexDirection: "row", alignItems: "center", gap: space.small, alignSelf: "stretch" },
  opened: { borderBottomLeftRadius: 0, borderBottomRightRadius: 0 },
  line: { borderTopWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: "row", alignItems: "center", gap: space.medium, paddingVertical: 8 },
  stacked: { gap: 6, paddingVertical: 10 },
  sliderRow: { paddingVertical: 8, gap: 2 },
  sliderHeading: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space.medium },
  sliderValue: { fontVariant: ["tabular-nums"] },
  offSwitch: { opacity: 0.4 },
  labels: { flex: 1 },
  // What a control over 40% of the row doesn't leave room for: it then has the next line to itself.
  wraps: { flexWrap: "wrap", alignContent: "center", rowGap: 6 },
  besideControl: { flexGrow: 1, flexShrink: 1, flexBasis: "56%" },
  named: { flexDirection: "row", alignItems: "center", gap: 6 },
  info: { width: 18, height: 18 },
  present: { flex: 1, textAlign: "right" },
  picker: { flexDirection: "row", alignItems: "center", gap: 4 },
  glassPicker: { minHeight: PILL_HEIGHT, paddingHorizontal: 14, paddingVertical: 6, gap: 8 },
  tonalPicker: { minHeight: 40, paddingLeft: 16, paddingRight: 12, paddingVertical: 6, gap: 8 },
  tonal: { borderRadius: 20 },
  value: { maxWidth: "100%" },
  word: { flexShrink: 1 },
  tallPicker: { minHeight: SEEN },
  glassWord: { fontWeight: "600" },
  arrows: { opacity: 0.6 },
  summary: { maxWidth: "45%", flexShrink: 1 },
  reset: { alignSelf: "flex-start" },
  segmented: { flexDirection: "row", padding: 2 },
  start: { alignSelf: "flex-start" },
  // Capsules, 44 dp with the space around the options, as GlassTabs is 40 px on the PC.
  glassSegmented: { padding: SEGMENT_INSET, borderRadius: SEGMENT_RADIUS },
  glassSegment: { borderRadius: SEGMENT_HEIGHT / 2 },
  glassSegmentWord: { fontSize: 14, fontWeight: "600" },
  segment: { minHeight: SEGMENT_HEIGHT, minWidth: SEEN, paddingHorizontal: 12, alignItems: "center", justifyContent: "center" },
  dense: { minWidth: SEEN - 4, paddingHorizontal: 8 },
  words: { flexDirection: "row" },
  input: { minHeight: SEEN, paddingHorizontal: 10 },
  pickerTarget: { minHeight: TOUCH, justifyContent: "center", flexShrink: 1 },
  glassInput: { borderRadius: SEEN / 2, paddingHorizontal: 14 },
  wide: { alignSelf: "stretch" },
  narrow: { width: 120 },
});
