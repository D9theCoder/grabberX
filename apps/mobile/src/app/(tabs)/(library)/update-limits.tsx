/**
 * Update with limits: one account's update, narrowed to its newest files or to posts from a date or between two
 * dates, instead of everything new. "Ask me after the first file" then asks to stop there or keep going.
 * The PC builds the update as usual and narrows it; away from the PC this phone does the same with its own update.
 */
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { describeUpdateLimit, NEWEST_FILE_CHOICES, updateLimitSchema } from "@grabberx/shared/lib/update-limits";
import type { UpdateLimit } from "@grabberx/shared/lib/update-limits";
import { act, ApiError } from "../../../core/api";
import { whyNot } from "../../../core/runs";
import { phoneDownloadsAvailable } from "../../../../modules/phone-downloads";
import { addFirstFileAsk } from "../../../state/first-file-ask";
import { useLibrary } from "../../../state/library-context";
import { updateOnPhone } from "../../../state/phone";
import { useAct } from "../../../state/use-pc";
import { NOTICE_SPACE, ProblemNotice } from "../../../ui/bars";
import { PrimaryButton } from "../../../ui/controls";
import { FieldRow, Group, Row, Segmented, StackedRow, SwitchRow } from "../../../ui/group";
import { Header, LargeTitle } from "../../../ui/header";
import { useLook } from "../../../ui/look";
import { Screen, useTopSpace } from "../../../ui/screen";
import { useTabScroll, useTabSpace } from "../../../ui/tab-space";
import { space, type, useColors } from "../../../ui/theme";
import { Text } from "../../../ui/text";

type Kind = UpdateLimit["kind"];
type Count = `${(typeof NEWEST_FILE_CHOICES)[number]}` | "other";

interface Draft {
  kind: Kind;
  count: Count;
  other: string;
  from: string;
  to: string;
  ask: boolean;
}

const OLD_PC = "Your PC's grabberX can't take limits yet. Update it on the PC, or use Update for everything new.";
const KINDS: ReadonlyArray<{ value: Kind; label: string }> = [
  { value: "newest", label: "Newest" },
  { value: "since", label: "Since" },
  { value: "between", label: "Between" },
];
const COUNTS: ReadonlyArray<{ value: Count; label: string }> = [
  ...NEWEST_FILE_CHOICES.map((count) => ({ value: String(count) as Count, label: String(count) })),
  { value: "other", label: "Other" },
];

/** The last limits used, so the screen opens on them next time. */
let last: Draft = { kind: "newest", count: "10", other: "", from: "", to: "", ask: true };

function toLimit(draft: Draft): unknown {
  if (draft.kind === "newest") return { kind: "newest", files: Number(draft.count === "other" ? draft.other : draft.count) };
  if (draft.kind === "since") return { kind: "since", from: draft.from.trim() };
  const from = draft.from.trim();
  const to = draft.to.trim();
  return { kind: "between", ...(from ? { from } : {}), ...(to ? { to } : {}) };
}

/** Asking after the first file means nothing when only one file is asked for. */
const canAsk = (draft: Draft) => !(draft.kind === "newest" && (draft.count === "1" || (draft.count === "other" && draft.other.trim() === "1")));

export default function UpdateLimitsScreen() {
  const { name } = useLocalSearchParams<{ name: string }>();
  const colors = useColors();
  const { material } = useLook();
  const top = useTopSpace();
  const tabSpace = useTabSpace();
  const onScroll = useTabScroll();
  const pc = useAct();
  const { access } = useLibrary();
  const [draft, setDraft] = useState<Draft>(last);
  const patch = (next: Partial<Draft>) => setDraft((current) => ({ ...current, ...next }));

  const here = pc.away && phoneDownloadsAvailable;
  const blocked = here ? null : whyNot(pc.away, access, "canDownload");
  const parsed = updateLimitSchema.safeParse(toLimit(draft));
  // Say what's wrong only once there's something to check.
  const typed = draft.kind === "newest" ? draft.count !== "other" || draft.other.trim() !== "" : draft.from.trim() !== "" || draft.to.trim() !== "";
  const problem = !parsed.success && typed ? (parsed.error.issues[0]?.message ?? "Check the limits.") : undefined;
  const back = () => (router.canGoBack() ? router.back() : router.replace("/"));

  async function start() {
    if (blocked) return pc.say(blocked, true);
    if (!parsed.success || !name) return;
    const limit = parsed.data;
    const ask = draft.ask && canAsk(draft);
    const answer = await pc.perform<{ runId: string | null }>("update", async (session) => {
      if (here) return { runId: (await updateOnPhone([name], limit)).ids[0] ?? null };
      try {
        const done = await act(session, { action: "account.update", account: name, limit });
        return { runId: typeof done.runId === "string" ? done.runId : null };
      } catch (error) {
        // An older PC refuses the field it doesn't know.
        if (error instanceof ApiError && /unrecognized/i.test(error.message)) throw new Error(OLD_PC);
        throw error;
      }
    });
    if (!answer) return;
    if (answer.runId === null) {
      pc.say(`This phone is updating ${name} already.`);
      return;
    }
    last = draft;
    if (ask) addFirstFileAsk(answer.runId, name, here);
    back();
  }

  return (
    <Screen header={<Header back={{ label: name ?? "Back", onPress: back }} />} floating={<ProblemNotice message={pc.message} />}>
      <ScrollView
        contentContainerStyle={[styles.page, { paddingTop: top, paddingBottom: tabSpace + NOTICE_SPACE }]}
        keyboardShouldPersistTaps="handled"
        onScroll={onScroll}
        scrollEventThrottle={16}
      >
        <LargeTitle title="Update with limits" subtitle={name} inset={false} />

        <Group>
          <Row label="Get">
            <Segmented label="Get" value={draft.kind} options={KINDS} onChange={(kind) => patch({ kind })} />
          </Row>
          {draft.kind === "newest" ? (
            <>
              {material ? (
                // Material's segments carry a check mark and need the whole width, or the label is squeezed to a letter a line.
                <StackedRow label="Files">
                  <Segmented label="Files" value={draft.count} options={COUNTS} dense stretch onChange={(count) => patch({ count })} />
                </StackedRow>
              ) : (
                <Row label="Files">
                  <Segmented label="Files" value={draft.count} options={COUNTS} dense onChange={(count) => patch({ count })} />
                </Row>
              )}
              {draft.count === "other" ? (
                <FieldRow label="How many" placeholder="25" keyboard="number-pad" value={draft.other} error={problem} onChange={(other) => patch({ other })} />
              ) : null}
            </>
          ) : (
            <>
              <FieldRow
                label={draft.kind === "since" ? "Posted on or after" : "From"}
                placeholder="YYYY-MM-DD"
                keyboard="numbers-and-punctuation"
                value={draft.from}
                error={draft.kind === "since" ? problem : undefined}
                onChange={(from) => patch({ from })}
              />
              {draft.kind === "between" ? (
                <FieldRow label="To" placeholder="YYYY-MM-DD" keyboard="numbers-and-punctuation" value={draft.to} error={problem} onChange={(to) => patch({ to })} />
              ) : null}
            </>
          )}
          {canAsk(draft) ? (
            <SwitchRow label="Ask me after the first file" hint="Then choose to stop there or keep going." value={draft.ask} onChange={(ask) => patch({ ask })} />
          ) : null}
        </Group>

        <Text style={[type.small, styles.note, { color: colors.ink2 }]}>
          {draft.kind === "newest"
            ? "Counts the newest files on the account, including ones already here. Photos and videos are fetched in separate steps, so each step can take this many."
            : draft.kind === "since"
              ? "Gets every post from that day up to today. Files already here are skipped."
              : "Leave one date empty to keep that end open. Files already here are skipped."}
        </Text>

        <View style={styles.actions}>
          <PrimaryButton
            label={parsed.success ? `Update ${describeUpdateLimit(parsed.data)}` : "Update"}
            busy={pc.busy === "update"}
            disabled={!parsed.success || pc.busy !== null || blocked !== null}
            onPress={() => void start()}
          />
          {blocked ? <Text style={[type.small, { color: colors.ink2 }]}>{blocked}</Text> : here ? <Text style={[type.small, { color: colors.ink2 }]}>On this phone, as your PC can't be reached.</Text> : null}
        </View>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: space.screen, gap: space.section },
  note: { paddingHorizontal: space.tight },
  actions: { gap: space.tight },
});
