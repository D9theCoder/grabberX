import { useCallback, useEffect, useState, useRef, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type { ViewInstance, LayoutChangeEvent } from "react-native";
import Animated, { SlideInDown, SlideOutDown, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DURATION } from "@grabberx/shared/lib/motion-core";
import { triggerHaptic } from "../state/haptics";
import { useLibrary } from "../state/library-context";
import { CloseButton, Notice } from "./controls";
import { Glass, GlassRow, useRealGlass } from "./glass";
import { useLook } from "./look";
import { MaterialTextButton, ripple } from "./material";
import { BASE, EASE_OUT, EXIT, PressScale } from "./motion";
import { rememberAnchor } from "./anchor";
import { useTabSpace } from "./tab-space";
import { Text } from "./text";
import { materialType, SEEN, space, TOUCH, useColors, type, useShape, radius, useMaterial } from "./theme";

export interface Message {
  text: string;
  danger?: boolean;
  /** A button beside the text, such as Undo after a delete. */
  action?: { label: string; onPress: () => void };
}

const MESSAGE_MS = 5000;
/** A message with a button stays longer, so there is time to reach it. */
const ACTION_MESSAGE_MS = 8000;

/** How the last action went. It leaves on its own, unless `keep` says the action is still going. */
export function useMessage(keep = false) {
  const [message, setMessage] = useState<Message | null>(null);

  useEffect(() => {
    if (!message || keep) return;
    const timer = setTimeout(() => setMessage(null), message.action ? ACTION_MESSAGE_MS : MESSAGE_MS);
    return () => clearTimeout(timer);
  }, [message, keep]);

  const say = useCallback((text: string, danger?: boolean, action?: Message["action"]) => {
    // "Saving…" is not an answer yet.
    if (!text.endsWith("…")) triggerHaptic(danger ? "stop" : "done");
    setMessage({ text, danger, action });
  }, []);
  const clear = useCallback(() => setMessage(null), []);
  return { message, say, clear };
}

export interface Action {
  label: string;
  /** The word under the icon, where the label is too long for a fifth of the bar. */
  short?: string;
  icon: (color: string) => ReactNode;
  onPress: () => void;
  /** Nothing to act on. */
  disabled?: boolean;
  /** Why it can't be done. The button looks off, and pressing it says why. */
  blocked?: string | null;
  danger?: boolean;
}

/**
 * The buttons under a selection, each an icon over its word. Classic: equal columns. Liquid Glass: a shared capsule, with
 * Delete on its own at the end.
 */
export function ActionBar({ actions, onBlocked, onStage }: { actions: Action[]; onBlocked: (why: string) => void; onStage?: boolean }) {
  if (useLook().glass) {
    const apart = actions.filter((action) => action.label === "Delete");
    const together = actions.filter((action) => action.label !== "Delete");
    return (
      <GlassRow>
        <View accessibilityRole="toolbar" style={actionBarStyles.groups} pointerEvents="box-none">
          {[together, apart].map((group, index) =>
            group.length > 0 ? (
              <Glass key={index} control radius={GLASS_SIZE / 2} clear={onStage} style={[actionBarStyles.capsule, group.length > 1 && actionBarStyles.joined, index === 1 && actionBarStyles.end]}>
                {group.map((action) => (
                  <ActionButton key={action.label} action={action} onBlocked={onBlocked} onStage={onStage} floating />
                ))}
              </Glass>
            ) : null,
          )}
        </View>
      </GlassRow>
    );
  }
  return (
    <View accessibilityRole="toolbar" style={actionBarStyles.bar}>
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
  floating,
}: {
  action: Action;
  onBlocked: (why: string) => void;
  onStage?: boolean;
  floating?: boolean;
}) {
  const colors = useColors();
  const { material } = useLook();
  const button = useRef<ViewInstance>(null);
  // On a capsule of glass the capsule answers the press.
  const onGlass = useRealGlass() && floating;
  const off = action.disabled || Boolean(action.blocked);
  // Material's toolbar draws its actions in the variant colour, as icon buttons do.
  const plain = floating || material ? (material ? colors.ink2 : colors.ink) : colors.accent;
  const color = off ? (onStage ? "rgba(252,252,252,0.4)" : colors.ink3) : onStage ? "#fcfcfc" : action.danger ? colors.danger : plain;
  const Item = onGlass || material ? Pressable : PressScale;
  return (
    <Item
      ref={button}
      accessibilityRole="button"
      accessibilityLabel={action.label}
      accessibilityState={{ disabled: off }}
      disabled={action.disabled}
      android_ripple={material ? ripple(color, true, 28) : undefined}
      onPress={() => {
        rememberAnchor(button.current);
        if (action.blocked) onBlocked(action.blocked);
        else action.onPress();
      }}
      style={floating ? actionBarStyles.floating : actionBarStyles.button}
    >
      <View style={actionBarStyles.icon}>{action.icon(color)}</View>
      <Text numberOfLines={1} maxFontSizeMultiplier={1.2} style={[material ? materialType.labelMedium : actionBarStyles.label, { color }]}>
        {action.short ?? action.label}
      </Text>
    </Item>
  );
}

const GLASS_SIZE = SEEN + 12;

const actionBarStyles = StyleSheet.create({
  bar: { flexDirection: "row" },
  button: { flex: 1, minHeight: TOUCH + 8, alignItems: "center", justifyContent: "center", gap: 2, paddingHorizontal: 4 },
  icon: { height: 24, justifyContent: "center" },
  label: { fontSize: 11, fontWeight: "500" },
  groups: { flexDirection: "row", justifyContent: "space-between", paddingHorizontal: space.tight },
  capsule: { flexDirection: "row" },
  // Not round a single icon, which must stay a circle.
  joined: { paddingHorizontal: space.tight },
  end: { marginLeft: "auto" },
  floating: { minWidth: GLASS_SIZE, height: GLASS_SIZE, alignItems: "center", justifyContent: "center", gap: 1, paddingHorizontal: 6 },
});

// It comes up as the tab bar goes down.
const rise = SlideInDown.duration(DURATION.dialog).easing(EASE_OUT);
const sink = SlideOutDown.duration(DURATION.exit).easing(EASE_OUT);

/** What lies at the bottom while items are chosen, in the tab bar's place. */
export function SelectionBar({ note, onLayout, children }: { note: string | null; onLayout: (event: LayoutChangeEvent) => void; children: ReactNode }) {
  const { glass, material } = useLook();
  const colors = useColors();
  const m = useMaterial();
  const shape = useShape();
  const insets = useSafeAreaInsets();
  if (material) {
    // Material's floating toolbar: a round container off the edges of the screen, and what it has to say on a pill above it.
    return (
      <Animated.View
        entering={rise}
        exiting={sink}
        style={[selectionBarStyles.toolbarPlace, { paddingBottom: insets.bottom + space.small }]}
        onLayout={onLayout}
        pointerEvents="box-none"
      >
        {note ? (
          <View style={[selectionBarStyles.toolbarNote, { backgroundColor: m.surfaceContainerHigh }]}>
            <Text style={[materialType.bodyMedium, { color: m.onSurfaceVariant, textAlign: "center" }]}>{note}</Text>
          </View>
        ) : null}
        <View style={[selectionBarStyles.toolbar, { backgroundColor: m.surfaceContainerHigh }]}>{children}</View>
      </Animated.View>
    );
  }
  if (glass) {
    return (
      <Animated.View
        entering={rise}
        exiting={sink}
        style={[selectionBarStyles.floating, { paddingBottom: insets.bottom + space.small }]}
        onLayout={onLayout}
        pointerEvents="box-none"
      >
        {note ? (
          <Glass panel radius={shape.field}>
            <Text style={[type.small, selectionBarStyles.floatingNote, { color: colors.ink }]}>{note}</Text>
          </Glass>
        ) : null}
        {children}
      </Animated.View>
    );
  }
  return (
    <Animated.View
      entering={rise}
      exiting={sink}
      style={[selectionBarStyles.bar, { backgroundColor: colors.paper, borderTopColor: colors.line, paddingBottom: insets.bottom + 4 }]}
      onLayout={onLayout}
    >
      {note ? <Text style={[type.small, selectionBarStyles.note, { color: colors.ink2 }]}>{note}</Text> : null}
      <View>{children}</View>
    </Animated.View>
  );
}

/** Material's elevation level 3. */
const TOOLBAR_SHADOW = "0 1px 3px rgba(0,0,0,0.3), 0 4px 8px 3px rgba(0,0,0,0.15)";

const selectionBarStyles = StyleSheet.create({
  bar: { position: "absolute", left: 0, right: 0, bottom: 0, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: space.tight },
  note: { textAlign: "center", paddingHorizontal: space.screen, paddingTop: space.tight },
  floating: { position: "absolute", left: space.medium, right: space.medium, bottom: 0, gap: space.small },
  floatingNote: { textAlign: "center", paddingHorizontal: space.screen, paddingVertical: space.small },
  toolbarPlace: { position: "absolute", left: space.screen, right: space.screen, bottom: 0, gap: space.small },
  toolbar: { minHeight: 64, borderRadius: 32, justifyContent: "center", paddingHorizontal: space.small, boxShadow: TOOLBAR_SHADOW },
  toolbarNote: { alignSelf: "center", borderRadius: 20, paddingHorizontal: space.screen, paddingVertical: 10, boxShadow: TOOLBAR_SHADOW },
});

/**
 * Notices closed with their cross, by text, on every screen at once. One comes back only after the trouble went away
 * and returned, so a closed notice doesn't follow the person from tab to tab.
 */
const closedNotices = new Set<string>();
const closedListeners = new Set<() => void>();
let closedVersion = 0;
function changeClosed(change: () => void) {
  change();
  closedVersion += 1;
  for (const listener of closedListeners) listener();
}
function useClosedNotices(): number {
  return useSyncExternalStore(
    (listener) => {
      closedListeners.add(listener);
      return () => closedListeners.delete(listener);
    },
    () => closedVersion,
  );
}

/** Room a list leaves at its end, so the notice never hides the last row for good. */
export const NOTICE_SPACE = 80;

/**
 * What is wrong with the connection, or `message` while there is one to show. It sits above the tab bar, or above
 * whatever covers the bottom `above` pixels instead.
 */
export function ProblemNotice({ message, above }: { message?: Message | null; above?: number }) {
  const { problem, refreshing, refresh } = useLibrary();
  const { glass, material } = useLook();
  const colors = useColors();
  const m = useMaterial();
  const shape = useShape();
  const tabs = useTabSpace();
  // A PC that does not answer has its own label in the header (ui/detached.tsx), so it gets no notice here.
  // Neither does a PC from before 1.1.41, which lists nothing while its offline copies are off.
  const text = !problem || problem.kind === "unreachable" || problem.kind === "disabled" ? null : problem.message;
  useClosedNotices();
  // A message closed here stays closed while it is there; once it has gone, the next one shows, even with the same words.
  const [closedMessage, setClosedMessage] = useState<string | null>(null);
  const messageText = message?.text ?? null;
  useEffect(() => {
    if (messageText === null) setClosedMessage(null);
  }, [messageText]);
  // The trouble went away: a later one shows again, even with the same words.
  useEffect(() => {
    if (text === null && closedNotices.size > 0) changeClosed(() => closedNotices.clear());
  }, [text]);
  const shown = message && message.text !== closedMessage ? message : null;
  const trouble = text !== null && !closedNotices.has(text) ? text : null;
  // Every notice can be closed; a message that leaves by itself (`useMessage`) can be closed sooner too.
  const close = () => {
    if (shown) setClosedMessage(shown.text);
    else if (trouble !== null) changeClosed(() => closedNotices.add(trouble));
  };
  if (!shown && trouble === null) return null;
  return <NoticeBox place={(above ?? tabs) + 12}>{draw()}</NoticeBox>;

  function draw() {
    if (material) {
      // Material's snackbar: the inverse surface, 4 dp corners, and its action in the inverse primary.
      return (
        <View accessibilityRole="alert" style={[problemNoticeStyles.snackbar, { backgroundColor: m.inverseSurface }]}>
          <Text style={[materialType.bodyMedium, problemNoticeStyles.snackText, { color: m.inverseOnSurface }]}>{shown ? shown.text : trouble}</Text>
          {shown?.action ? (
            <MaterialTextButton label={shown.action.label} color={m.inversePrimary} onPress={shown.action.onPress} />
          ) : shown ? null : (
            <MaterialTextButton label={refreshing ? "Trying…" : "Try again"} color={m.inversePrimary} onPress={() => void refresh()} />
          )}
          <CloseButton onPress={close} color={m.inverseOnSurface} />
        </View>
      );
    }
    const content = shown?.action ? (
      <Notice bare text={shown.text} danger={shown.danger} action={shown.action.label} onAction={shown.action.onPress} onClose={close} />
    ) : shown ? (
      <Notice bare text={shown.text} danger={shown.danger} onClose={close} />
    ) : (
      <Notice bare={glass} text={trouble!} action={refreshing ? "Trying…" : "Try again"} onAction={() => void refresh()} onClose={close} />
    );
    if (glass) {
      return (
        <Glass panel radius={shape.field}>
          {content}
        </Glass>
      );
    }
    return <View style={[problemNoticeStyles.boxed, { backgroundColor: colors.sunken, borderColor: colors.line }]}>{content}</View>;
  }
}

const FROM = 12;
const noticeIn = () => {
  "worklet";
  return { initialValues: { opacity: 0, transform: [{ translateY: FROM }] }, animations: { opacity: withTiming(1, BASE), transform: [{ translateY: withTiming(0, BASE) }] } };
};
const noticeOut = () => {
  "worklet";
  return { initialValues: { opacity: 1, transform: [{ translateY: 0 }] }, animations: { opacity: withTiming(0, EXIT), transform: [{ translateY: withTiming(FROM, EXIT) }] } };
};

/**
 * It floats because it arrives on its own, and nothing on the screen may move when it does. It rises a little and leaves the
 * same way; another message only changes the words in it.
 */
function NoticeBox({ place, children }: { place: number; children: ReactNode }) {
  return (
    <Animated.View entering={noticeIn} exiting={noticeOut} style={[problemNoticeStyles.float, { bottom: place }]}>
      {children}
    </Animated.View>
  );
}

const problemNoticeStyles = StyleSheet.create({
  float: { position: "absolute", left: 16, right: 16 },
  boxed: { borderRadius: radius.medium, borderWidth: StyleSheet.hairlineWidth, elevation: 4 },
  message: { paddingHorizontal: 14, paddingVertical: 14 },
  snackbar: { flexDirection: "row", alignItems: "center", minHeight: 48, borderRadius: 4, paddingLeft: 16, paddingRight: 8, elevation: 3 },
  snackText: { flex: 1, paddingVertical: 14, paddingRight: 8 },
});
