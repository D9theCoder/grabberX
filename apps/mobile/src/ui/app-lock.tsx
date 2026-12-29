import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { AppState, StyleSheet, View } from "react-native";
import { hideInRecents } from "../../modules/phone-services";
import { isLocked, isShown, lockEnabled, subscribeLock, unlock } from "../state/app-lock";
import { PrimaryButton } from "./controls";
import { createIcon } from "./icons";
import { space, type, useColors } from "./theme";
import { Text } from "./text";

const LockIcon = createIcon("M6 11h12v10H6zM8.5 11V7.5a3.5 3.5 0 0 1 7 0V11");

/** Covers the app while it's locked, and hides what's under it from the screen reader too. */
export function AppLock({ children }: { children: ReactNode }) {
  const locked = useSyncExternalStore(subscribeLock, isLocked);

  // Android 13 and later show a blank card for the app in recent apps while the lock is on.
  useEffect(() => {
    if (lockEnabled()) hideInRecents(true);
  }, []);

  return (
    <View style={styles.fill}>
      <View style={styles.fill} importantForAccessibility={locked ? "no-hide-descendants" : "auto"}>
        {children}
      </View>
      {locked ? <Cover /> : null}
    </View>
  );
}

function Cover() {
  const colors = useColors();
  const [note, setNote] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const asked = useRef(false);
  const shown = useSyncExternalStore(subscribeLock, isShown);

  const ask = async () => {
    setAsking(true);
    const result = await unlock();
    setAsking(false);
    // Cancelled, or not asked because the app was still starting: the button is the way on, with nothing to explain.
    const failed = result.startsWith("error:") && result !== "error:no-activity";
    setNote(failed ? `Android couldn't check it's you: ${result.slice("error:".length)}` : null);
  };
  const askRef = useRef(ask);
  askRef.current = ask;

  // Asks once by itself when the cover goes up with the app in front; after that, the button asks.
  useEffect(() => {
    if (!shown) return;
    const askOnce = () => {
      if (asked.current || AppState.currentState !== "active") return;
      asked.current = true;
      void askRef.current();
    };
    askOnce();
    const subscription = AppState.addEventListener("change", askOnce);
    return () => subscription.remove();
  }, [shown]);

  return (
    <View style={[StyleSheet.absoluteFill, styles.cover, { backgroundColor: colors.paper }]} accessibilityViewIsModal>
      <LockIcon color={colors.ink2} size={40} />
      <Text style={[type.title, { color: colors.ink }]} accessibilityRole="header">
        grabberX is locked
      </Text>
      {note ? <Text style={[type.small, styles.note, { color: colors.ink2 }]}>{note}</Text> : null}
      <PrimaryButton main label="Unlock" busy={asking} onPress={() => void ask()} style={styles.button} />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  cover: { alignItems: "center", justifyContent: "center", gap: space.medium, padding: space.screen },
  note: { textAlign: "center" },
  button: { marginTop: space.small, minWidth: 160 },
});
