import { createContext, useMemo, useRef } from "react";
import type { ReactNode, RefObject } from "react";
import { View } from "react-native";
import type { StyleProp, ViewInstance, ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import type { SharedValue } from "react-native-reanimated";
import type { Rect } from "../core/look";

/** The body a menu's button sits in, such as a capsule of glass: the whole of it turns into the menu. */
export interface AnchorBody {
  node: RefObject<ViewInstance | null>;
  /** 1 while the menu's glass stands in for the body, which then draws nothing. */
  away: SharedValue<number>;
  /** What lies on the body, for the menu's glass to carry while it leaves and comes back. */
  label: ReactNode;
  /** The paint of a body that isn't glass, which the menu's glass gives way to as it comes back. */
  face?: StyleProp<ViewStyle>;
}

export type Anchor = Rect & { body?: AnchorBody };

export const InAnchor = createContext<AnchorBody | null>(null);

export function useAnchorBody(): AnchorBody {
  const node = useRef<ViewInstance>(null);
  const away = useSharedValue(0);
  return useMemo(() => ({ node, away, label: null as ReactNode, face: undefined as StyleProp<ViewStyle> }), [away]);
}

/** What a menu button inside is part of. It becomes its menu, so `label` is what it shows, drawn without its glass. */
export function MenuAnchor({ body, label, face, children }: { body: AnchorBody; label: ReactNode; face?: StyleProp<ViewStyle>; children: ReactNode }) {
  body.label = label;
  body.face = face;
  // The worklet takes the value alone: `body` also holds elements, which can't be copied to the UI thread.
  const { away } = body;
  const gone = useAnimatedStyle(() => ({ opacity: 1 - away.value }));
  return (
    <Animated.View style={gone}>
      <View ref={body.node} collapsable={false}>
        <InAnchor value={body}>{children}</InAnchor>
      </View>
    </Animated.View>
  );
}

let last: Anchor | null = null;

/** Where the control just pressed is, for the menu or question it opens to grow out of. */
export function rememberAnchor(node: ViewInstance | null, body?: AnchorBody | null): void {
  (body?.node.current ?? node)?.measureInWindow((x, y, width, height) => {
    last = { x, y, width, height, body: body ?? undefined };
  });
}

export const lastAnchor = (): Anchor | null => last;

/** Whether both are the same control. It may have moved or grown meanwhile, so a body is told by itself, not by its place. */
export function isSameAnchor(a: Anchor | null, b: Anchor | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.body !== b.body) return false;
  return a.body !== undefined || (a.x === b.x && a.y === b.y);
}
