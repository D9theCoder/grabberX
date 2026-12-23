import { CameraView, useCameraPermissions } from "expo-camera";
import { useEffect, useRef, useState } from "react";
import type { ComponentProps } from "react";
import { BackHandler, KeyboardAvoidingView, Linking, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ApiError } from "../core/api";
import { looksLikePairingLink } from "../core/api";
import { useLibrary } from "../state/library-context";
import { InGroup, PrimaryButton, TextButton, usePageGlass } from "../ui/controls";
import { Glass } from "../ui/glass";
import { useLook } from "../ui/look";
import { ON_STAGE, STAGE, type, useColors, useShape } from "../ui/theme";
import { Text, TextInput } from "../ui/text";

export default function PairScreen() {
  const { pairWith, unpairedReason } = useLibrary();
  return (
    <PairForm
      title="Pair with your PC"
      intro="In grabberX on the PC, open Settings, then Phones, and choose Pair a phone. Then scan the code it shows."
      note={unpairedReason}
      onPair={pairWith}
    />
  );
}

/** Scanning or pasting a pairing code; `onPair` rejects with what to tell the user. */
export function PairForm({ title, intro, note, onPair }: { title: string; intro: string; note?: string | null; onPair: (link: string) => Promise<void> }) {
  const colors = useColors();
  const { glass } = useLook();
  const [permission, requestPermission] = useCameraPermissions();
  const [scanning, setScanning] = useState(false);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The camera reports the same code many times a second, and the code works once.
  const scanned = useRef(false);

  useEffect(() => {
    if (!scanning) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      setScanning(false);
      return true;
    });
    return () => subscription.remove();
  }, [scanning]);

  async function submit(value: string) {
    setBusy(true);
    setError(null);
    try {
      await onPair(value);
    } catch (cause) {
      if (cause instanceof ApiError && cause.kind === "unreachable") {
        setError("Can't reach your PC. Check that the phone is on the same network as the PC, or on Tailscale.");
      } else {
        setError(cause instanceof Error ? cause.message : "Pairing failed.");
      }
      setBusy(false);
    }
  }

  async function startScanning() {
    setError(null);
    const granted = permission?.granted || (await requestPermission()).granted;
    if (!granted) {
      setError("grabberX needs the camera to scan the code. You can allow it in the phone's settings, or paste the link instead.");
      return;
    }
    scanned.current = false;
    setScanning(true);
  }

  if (scanning) {
    return (
      <View style={styles.camera}>
        <CameraView
          style={StyleSheet.absoluteFill}
          barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
          onBarcodeScanned={({ data }) => {
            // Any other QR code in view is ignored.
            if (scanned.current || !looksLikePairingLink(data)) return;
            scanned.current = true;
            setScanning(false);
            void submit(data);
          }}
        />
        <SafeAreaView style={styles.cameraChrome}>
          <Text style={[type.body, styles.cameraText]}>Point the camera at the code on your PC</Text>
          <InGroup value>
            <TextButton label="Cancel" onPress={() => setScanning(false)} style={glass ? undefined : styles.cancel} />
          </InGroup>
        </SafeAreaView>
      </View>
    );
  }

  return (
    <SafeAreaView style={{ flex: 1 }}>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text accessibilityRole="header" style={[type.display, { color: colors.ink }]}>
            {title}
          </Text>
          <Text style={[type.body, { color: colors.ink2 }]}>{intro}</Text>
          {note ? <Text style={[type.body, { color: colors.ink }]}>{note}</Text> : null}
          <PrimaryButton label="Scan QR code" busy={busy} onPress={() => void startScanning()} />
          {permission && !permission.granted && !permission.canAskAgain ? (
            <TextButton label="Open phone settings" onPress={() => void Linking.openSettings()} />
          ) : null}
          <View style={styles.paste}>
            <Text style={[type.small, { color: colors.ink2 }]}>Or paste the pairing link</Text>
            <LinkField
              accessibilityLabel="Pairing link"
              value={link}
              onChangeText={setLink}
              placeholder="https://192.168.1.10:3211/m/pair#…"
              placeholderTextColor={colors.ink3}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              returnKeyType="go"
              onSubmitEditing={() => void submit(link)}
            />
            <TextButton label="Pair" disabled={busy || link.trim() === ""} onPress={() => void submit(link)} />
          </View>
          {error ? (
            <Text accessibilityRole="alert" style={[type.body, { color: colors.danger }]}>
              {error}
            </Text>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

/** Glass on a page of Liquid Glass, as the PC's fields are, else a fill. */
function LinkField(props: ComponentProps<typeof TextInput>) {
  const colors = useColors();
  const shape = useShape();
  const ground = usePageGlass();
  if (ground === null) return <TextInput {...props} style={[styles.input, { color: colors.ink, backgroundColor: colors.fill, borderRadius: shape.field }]} />;
  return (
    <Glass surface radius={shape.field} ground={ground}>
      <TextInput {...props} style={[styles.input, { color: colors.ink }]} />
    </Glass>
  );
}

const styles = StyleSheet.create({
  content: { flexGrow: 1, justifyContent: "center", padding: 24, gap: 16 },
  paste: { gap: 8, marginTop: 8 },
  input: { fontSize: 16, minHeight: 44, paddingHorizontal: 12 },
  camera: { flex: 1, backgroundColor: STAGE },
  cameraChrome: { flex: 1, justifyContent: "space-between", alignItems: "center", padding: 24 },
  cameraText: { color: ON_STAGE, backgroundColor: "rgba(0,0,0,0.6)", borderRadius: 10, paddingHorizontal: 14, paddingVertical: 8, overflow: "hidden" },
  cancel: { backgroundColor: "#ffffff", borderRadius: 22, paddingHorizontal: 24 },
});
