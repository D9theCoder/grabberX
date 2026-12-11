import { useEffect, useState } from "react";
import { Alert, StyleSheet, Text, View } from "react-native";
import { SecondaryButton } from "./controls";
import { useLook } from "./look";
import { Popover } from "./popover";
import { space, type, useColors } from "./theme";

interface Question {
  title: string;
  body: string;
  action: string;
  onConfirm: () => void;
}

/** Set while Liquid Glass is on: it asks from the control that was pressed instead of the system's dialog. */
let ask: ((question: Question) => void) | null = null;

/** Asks before something that can't be undone. */
export function confirm(question: Question) {
  if (ask) {
    ask(question);
    return;
  }
  const { title, body, action, onConfirm } = question;
  Alert.alert(title, body, [
    { text: "Cancel", style: "cancel" },
    { text: action, style: "destructive", onPress: onConfirm },
  ]);
}

export function ConfirmHost() {
  const { glass } = useLook();
  const colors = useColors();
  const [question, setQuestion] = useState<Question | null>(null);

  useEffect(() => {
    if (!glass) return;
    ask = setQuestion;
    return () => {
      ask = null;
    };
  }, [glass]);

  if (!glass) return null;
  const close = () => setQuestion(null);
  return (
    <Popover open={question !== null} onClose={close}>
      <View style={styles.body}>
        <Text accessibilityRole="header" style={[type.title, { color: colors.ink }]}>
          {question?.title}
        </Text>
        <Text style={[type.small, { color: colors.ink2 }]}>{question?.body}</Text>
        <SecondaryButton
          danger
          label={question?.action ?? ""}
          onPress={() => {
            close();
            question?.onConfirm();
          }}
          style={styles.action}
        />
        <SecondaryButton label="Cancel" onPress={close} />
      </View>
    </Popover>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: space.screen, paddingVertical: space.small, gap: space.small },
  action: { marginTop: space.small },
});
