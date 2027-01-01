import { View, StyleSheet } from "react-native";
import { describeChange, YES_WORDS } from "../../core/pc-queue";
import { bytesOf } from "../../core/outbox";
import type { OutboxJob } from "../../core/outbox";
import { counted } from "../../core/look";
import { formatBytes } from "@grabberx/shared/lib/format";
import { allowJob, dropJob, useOutbox } from "../../state/outbox";
import { confirm } from "../../ui/overlays";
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
  const outbox = useOutbox();
  const files = (job: OutboxJob) => `Add ${counted(job.files.length, "file")} (${formatBytes(bytesOf(job.files))}) to ${job.make ? "the new folder " : ""}${job.folder}`;
  const takeBack = (job: OutboxJob) =>
    confirm({ title: "Don't add these files?", body: "grabberX deletes its copies of them. Your originals stay where they are.", action: "Don't add", onConfirm: () => dropJob(job.id) });
  const tooOld = useQueueTooOld();
  const { away } = useMedia();
  const { refresh } = useLibrary();
  const colors = useColors();
  const asked = queue.filter((entry) => entry.state !== "waiting");
  const waiting = queue.filter((entry) => entry.state === "waiting");
  return (
    <SettingsPage title="Waiting changes" from="Back">
      {tooOld && waiting.length > 0 ? <Notice text="Your PC's grabberX is too old to take these. They wait until you update it there." /> : null}
      {queue.length + outbox.length === 0 ? <Text style={[type.body, { color: colors.ink2 }]}>No waiting changes. Changes you make while your PC is away are listed here until it has them.</Text> : null}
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
                <TextButton label={entry.state === "no" ? "Discard" : "Keep the PC's"} accessibilityLabel={`${entry.state === "no" ? "Discard" : "Keep the PC's"}: ${describeChange(entry.change)}`} onPress={() => dropChange(entry.id)} />
              </View>
            </Row>
          ))}
        </Group>
      ) : null}
      {outbox.length > 0 ? (
        <Group title="Photos and videos" info="Copies of them wait in grabberX. A large file that is cut off continues where it stopped.">
          {outbox.map((job) => (
            <Row key={job.id} label={files(job)} hint={job.why} tone={job.state === "no" ? "danger" : undefined}>
              <View style={styles.choices}>
                {job.state === "waiting" ? null : (
                  <TextButton
                    label={job.state === "ask" ? "Add to that folder" : "Try again"}
                    onPress={() => {
                      allowJob(job.id);
                      void refresh();
                    }}
                  />
                )}
                <TextButton label="Cancel" accessibilityLabel={`Cancel: ${files(job)}`} onPress={() => takeBack(job)} />
              </View>
            </Row>
          ))}
        </Group>
      ) : null}
      {waiting.length > 0 ? (
        <Group title={away ? "Waiting for your PC" : "Sending to your PC"} info="They go to your PC in this order as soon as it can be reached. A change that clashes with one made on the PC is asked about here first.">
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
