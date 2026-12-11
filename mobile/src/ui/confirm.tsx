import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { SecondaryButton } from "./controls";
import { useLook } from "./look";
import { Popover } from "./popover";
import { Sheet } from "./sheet";
import { Text } from "./text";
import { space, type, useColors } from "./theme";

interface Question {
  title: string;
  body: string;
  action: string;
  onConfirm: () => void;
}

let ask: ((question: Question) => void) | null = null;

/** Asks before something that can't be undone. */
export function confirm(question: Question) {
  ask?.(question);
}

/** Classic asks from a bottom sheet, as the PC's phone pages do; Liquid Glass from the control that was pressed. */
export function ConfirmHost() {
  const { glass } = useLook();
  const colors = useColors();
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState<Question | null>(null);

  useEffect(() => {
    ask = (next) => {
      setQuestion(next);
      setOpen(true);
    };
    return () => {
      ask = null;
    };
  }, []);

  const close = () => setOpen(false);
  const confirmed = () => {
    close();
    question?.onConfirm();
  };
  const words = (
    <View style={styles.words}>
      <Text accessibilityRole="header" style={[type.title, { color: colors.ink }]}>
        {question?.title}
      </Text>
      <Text style={[glass ? type.small : type.body, { color: colors.ink2 }]}>{question?.body}</Text>
    </View>
  );

  if (glass) {
    return (
      <Popover open={open} onClose={close}>
        <View style={styles.popover}>
          {words}
          <SecondaryButton danger label={question?.action ?? ""} onPress={confirmed} />
          <SecondaryButton plain label="Cancel" onPress={close} />
        </View>
      </Popover>
    );
  }
  return (
    <Sheet open={open} onClose={close}>
      <View style={styles.sheet}>
        {words}
        <View style={styles.buttons}>
          <SecondaryButton plain label="Cancel" onPress={close} style={styles.fill} />
          <SecondaryButton danger label={question?.action ?? ""} onPress={confirmed} style={styles.fill} />
        </View>
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  words: { gap: space.tight },
  popover: { paddingHorizontal: space.screen, paddingVertical: space.small, gap: space.small },
  sheet: { paddingHorizontal: space.screen, paddingTop: space.tight, gap: space.screen },
  buttons: { flexDirection: "row", gap: space.small },
});
