import { createContext, use, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { BackHandler, StyleSheet, View } from "react-native";
import { Backdrop } from "./glass";
import { useColors } from "./theme";

type Put = (key: string, node: ReactNode | null) => void;

const PortalContext = createContext<Put | null>(null);

/**
 * Draws sheets, menus and flying pictures over every screen, tab bar included. Unlike a Modal they stay in the same
 * window, so glass can see the screen behind them and an animation can cross from one screen into another.
 */
export function PortalHost({ children }: { children: ReactNode }) {
  const [nodes, setNodes] = useState<ReadonlyMap<string, ReactNode>>(new Map());
  const put = useCallback<Put>((key, node) => {
    setNodes((current) => {
      if (node === null && !current.has(key)) return current;
      const next = new Map(current);
      if (node === null) next.delete(key);
      else next.set(key, node);
      return next;
    });
  }, []);
  const colors = useColors();
  return (
    <PortalContext value={put}>
      <Backdrop style={[styles.fill, { backgroundColor: colors.paper }]}>{children}</Backdrop>
      {[...nodes].map(([key, node]) => (
        <View key={key} style={StyleSheet.absoluteFill} pointerEvents="box-none">
          {node}
        </View>
      ))}
    </PortalContext>
  );
}

export function Portal({ children }: { children: ReactNode }) {
  const put = use(PortalContext);
  const key = useId();
  if (!put) throw new Error("Portal needs PortalHost above it.");
  useLayoutEffect(() => put(key, children), [put, key, children]);
  useEffect(() => () => put(key, null), [put, key]);
  return null;
}

/** Android's Back closes the layer on top before anything else. */
export function useBackLayer(open: boolean, close: () => void) {
  const latest = useRef(close);
  latest.current = close;
  // Listens from the moment the layer opens: listening again on each render would move it above layers opened later.
  useEffect(() => {
    if (!open) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      latest.current();
      return true;
    });
    return () => subscription.remove();
  }, [open]);
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
