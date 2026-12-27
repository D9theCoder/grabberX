import { createContext, useMemo, useRef } from "react";
import type { ReactNode, RefObject } from "react";
import { View } from "react-native";
import type { ViewInstance } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import type { SharedValue } from "react-native-reanimated";
import type { Rect } from "../core/look";

/** The body a menu's button sits in, such as a capsule of glass: the menu swells out of the whole of it. */
export interface AnchorBody {
  node: RefObject<ViewInstance | null>;
  /** How it gives while the menu holds on to it: dp towards the menu, and its width and height, 1 at rest. */
  sag: SharedValue<number>;
  squeezeX: SharedValue<number>;
  squeezeY: SharedValue<number>;
  /** Goes up as its menu has gone back in, which its glass answers. */
  nods: SharedValue<number>;
  /** It isn't glass, so no neck of glass holds on to it. */
  painted: boolean;
}

export type Anchor = Rect & { body?: AnchorBody };

export const InAnchor = createContext<AnchorBody | null>(null);

export function useAnchorBody(): AnchorBody {
  const node = useRef<ViewInstance>(null);
  const sag = useSharedValue(0);
  const squeezeX = useSharedValue(1);
  const squeezeY = useSharedValue(1);
  const nods = useSharedValue(0);
  return useMemo(() => ({ node, sag, squeezeX, squeezeY, nods, painted: false }), [sag, squeezeX, squeezeY, nods]);
}

/** What a menu button inside is part of. */
export function MenuAnchor({ body, painted = false, children }: { body: AnchorBody; painted?: boolean; children: ReactNode }) {
  body.painted = painted;
  // The worklet takes the values alone: `body` also holds a ref, which can't be copied to the UI thread.
  const { sag, squeezeX, squeezeY } = body;
  const giving = useAnimatedStyle(() => ({ transform: [{ translateY: sag.value }, { scaleX: squeezeX.value }, { scaleY: squeezeY.value }] }));
  return (
    <Animated.View style={giving}>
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
