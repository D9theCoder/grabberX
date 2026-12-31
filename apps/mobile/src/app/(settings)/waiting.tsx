import { View, StyleSheet } from "react-native";
import { describeChange, YES_WORDS } from "../../core/pc-queue";
import { SettingsPage } from "../../settings/page";
import { useMedia } from "../../state/library-context";
import { allowChange, dropChange, useQueue, useQueueTooOld } from "../../state/pc-queue";
import { Notice, TextButton } from "../../ui/controls";
import { Group, Row } from "../../ui/group";
import { Text } from "../../ui/text";
import { type, useColors } from "../../ui/theme";
import { useLibrary } from "../../state/library-context";

/** Changes made while the PC was away: what waits, what the PC asks about, and what it couldn't do. */
export default function WaitingScreen() {
  const queue = useQueue();
  const tooOld = useQueueTooOld();
  const { away } = useMedia();
  const { refresh } = useLibrary();
  const colors = useColors();
  const asked = queue.filter((entry) => entry.state !== "waiting");
  const waiting = queue.filter((entry) => entry.state === "waiting");
  return (
    <SettingsPage title="Waiting changes">
      {tooOld && waiting.length > 0 ? <Notice text="Your PC's grabberX is too old to take these. They wait until you update it there." /> : null}
      {queue.length === 0 ? <Text style={[type.body, { color: colors.ink2 }]}>Nothing waits. Changes you make while your PC is away are listed here until it has them.</Text> : null}
      {asked.length > 0 ? (
        <Group title="Your PC asks">
          {asked.map((entry) => (
            <Row key={entry.id} label={describeChange(entry.change)} hint={entry.why} tone={entry.state === "no" ? "danger" : undefined}>
              <View style={styles.choices}>
                <TextButton
                  label={entry.state === "no" ? "Try again" : YES_WORDS[entry.change.action]}
                  onPress={() => {
                    allowChange(entry.id);
                    void refresh();
                  }}
                />
                <TextButton label={entry.state === "no" ? "Drop" : "Keep the PC's"} accessibilityLabel={`Drop: ${describeChange(entry.change)}`} onPress={() => dropChange(entry.id)} />
              </View>
            </Row>
          ))}
        </Group>
      ) : null}
      {waiting.length > 0 ? (
        <Group title={away ? "Waiting for your PC" : "Being sent"} footer="They go to your PC in this order as soon as it can be reached. A change that clashes with one made on the PC is asked about here first.">
          {waiting.map((entry) => (
            <Row key={entry.id} label={describeChange(entry.change)}>
              <TextButton label="Cancel" accessibilityLabel={`Cancel: ${describeChange(entry.change)}`} onPress={() => dropChange(entry.id)} />
            </Row>
          ))}
        </Group>
      ) : null}
    </SettingsPage>
  );
}

const styles = StyleSheet.create({ choices: { alignItems: "flex-end" } });
