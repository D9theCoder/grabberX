/**
 * Update with limits, for one account or the chosen ones (`name`, with commas between them): what their updates get, from
 * now on or this once, and how far back this one goes. "Ask me after the first file" then asks to stop there or keep going.
 * The PC builds the update as usual and changes it; away from the PC this phone does the same with its own update.
 */
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { formatCount } from "@grabberx/shared/lib/format";
import type { Media } from "@grabberx/shared/lib/spec";
import { CONTENT_LABELS, contentChoices } from "@grabberx/shared/lib/stories";
import { describeUpdateLimit, NEWEST_FILE_CHOICES, updateLimitSchema } from "@grabberx/shared/lib/update-limits";
import type { UpdateLimit } from "@grabberx/shared/lib/update-limits";
import { contentOffered, isSameTake, MEDIA, MEDIA_LABELS, NOTHING_TAKEN, patchedTake, sharedTake, TAKE_HINTS } from "@grabberx/shared/lib/update-take";
import type { AccountTake, TakePatch } from "@grabberx/shared/lib/update-take";
import { act, ApiError, fetchTakes } from "../../../core/api";
import { updatedAllMessage, updatedHereMessage, whyNot } from "../../../core/runs";
import { phoneDownloadsAvailable } from "../../../../modules/phone-downloads";
import { addFirstFileAsk } from "../../../state/first-file-ask";
import { useLibrary } from "../../../state/library-context";
import { takesOnPhone, updateOnPhone } from "../../../state/phone";
import { useAct, usePc } from "../../../state/use-pc";
import { NOTICE_SPACE, ProblemNotice } from "../../../ui/bars";
import { PrimaryButton, SecondaryButton } from "../../../ui/controls";
import { FieldRow, Group, Segmented, StackedRow, SwitchRow } from "../../../ui/group";
import { Header, LargeTitle } from "../../../ui/header";
import { Screen, useTopSpace } from "../../../ui/screen";
import { useTabScroll, useTabSpace } from "../../../ui/tab-space";
import { space, type, useColors } from "../../../ui/theme";
import { Text } from "../../../ui/text";

/** "all" is no limit: everything new, for who came to change what updates get. */
type Kind = UpdateLimit["kind"] | "all";
type Count = `${(typeof NEWEST_FILE_CHOICES)[number]}` | "other";

interface Draft {
  kind: Kind;
  count: Count;
  other: string;
  from: string;
  to: string;
  ask: boolean;
}

const OLD_PC = "Your PC's grabberX is too old for this. Update it on the PC, or use Update for everything new.";
const KINDS: ReadonlyArray<{ value: Kind; label: string }> = [
  { value: "all", label: "All new" },
  { value: "newest", label: "Newest" },
  { value: "since", label: "Since" },
  { value: "between", label: "Between" },
];
const COUNTS: ReadonlyArray<{ value: Count; label: string }> = [
  ...NEWEST_FILE_CHOICES.map((count) => ({ value: String(count) as Count, label: String(count) })),
  { value: "other", label: "Other" },
];

/** The last limits used, so the screen opens on them next time. */
let last: Draft = { kind: "all", count: "10", other: "", from: "", to: "", ask: true };

function toLimit(draft: Draft): unknown {
  if (draft.kind === "newest") return { kind: "newest", files: Number(draft.count === "other" ? draft.other : draft.count) };
  if (draft.kind === "since") return { kind: "since", from: draft.from.trim() };
  const from = draft.from.trim();
  const to = draft.to.trim();
  return { kind: "between", ...(from ? { from } : {}), ...(to ? { to } : {}) };
}

/** Asking after the first file means nothing when only one file is asked for. */
const canAsk = (draft: Draft) => draft.kind !== "all" && !(draft.kind === "newest" && (draft.count === "1" || (draft.count === "other" && draft.other.trim() === "1")));

const MEDIA_OPTIONS = MEDIA.map((value) => ({ value, label: MEDIA_LABELS[value] }));

/** Posts, stories and highlights, and which files of them. One that the accounts differ in is left alone until it is pressed. */
function TakeGroup({ takes, patch, footer, onPatch }: { takes: readonly AccountTake[]; patch: TakePatch; footer?: string; onPatch: (next: TakePatch) => void }) {
  const now = sharedTake(takes);
  const kinds = contentOffered(takes.map((take) => take.site));
  const files = patch.media ?? now.media ?? "";
  const options: ReadonlyArray<{ value: Media | ""; label: string }> = now.media === undefined ? [{ value: "", label: "As now" }, ...MEDIA_OPTIONS] : MEDIA_OPTIONS;
  return (
    <Group title="What to get" footer={footer}>
      {kinds.length > 1
        ? kinds.map((kind) => {
            const has = takes.filter((take) => take.content.includes(kind)).length;
            const able = takes.filter((take) => contentChoices(take.site).includes(kind)).length;
            const differs = patch.content?.[kind] === undefined && has > 0 && has < able;
            const hint = differs
              ? `On for ${has} of ${able}. It stays so unless you change it.`
              : kind === "posts"
                ? undefined
                : able < takes.length
                  ? `For the ${able} ${able === 1 ? "account" : "accounts"} whose site has them.`
                  : TAKE_HINTS[kind];
            return (
              <SwitchRow
                key={kind}
                label={CONTENT_LABELS[kind]}
                hint={hint}
                value={patch.content?.[kind] ?? has === able}
                onChange={(on) => onPatch({ ...patch, content: { ...patch.content, [kind]: on } })}
              />
            );
          })
        : null}
      <StackedRow label="Photos or videos">
        <Segmented label="Photos or videos" value={files} options={options} dense stretch onChange={(next) => onPatch({ ...patch, media: next === "" ? undefined : next })} />
      </StackedRow>
    </Group>
  );
}

export default function UpdateLimitsScreen() {
  const { name = "" } = useLocalSearchParams<{ name: string }>();
  const names = useMemo(() => name.split(",").filter(Boolean), [name]);
  const one = names.length === 1 ? names[0]! : null;
  const whom = one ?? `${formatCount(names.length)} accounts`;
  const colors = useColors();
  const top = useTopSpace();
  const tabSpace = useTabSpace();
  const onScroll = useTabScroll();
  const pc = useAct();
  const { access } = useLibrary();
  const [draft, setDraft] = useState<Draft>(last);
  const [take, setTake] = useState<TakePatch>({});
  const [once, setOnce] = useState(false);
  const patch = (next: Partial<Draft>) => setDraft((current) => ({ ...current, ...next }));

  const here = pc.away && phoneDownloadsAvailable;
  const blocked = here ? null : whyNot(pc.away, access, "canDownload");
  // What they get now, from whichever of the two does the update.
  const onPc = usePc(`takes:${name}`, (session) => fetchTakes(session, names), () => null);
  const [onPhone, setOnPhone] = useState<AccountTake[]>([]);
  useEffect(() => {
    if (!here) return;
    let live = true;
    takesOnPhone(names).then((takes) => live && setOnPhone(takes), () => {});
    return () => {
      live = false;
    };
  }, [here, names]);
  const takes = here ? onPhone : (onPc.data ?? []);
  const patched = takes.map((now) => ({ now, next: patchedTake(now.site, now, take) }));
  const empty = patched.some(({ next }) => next === null);
  const changed = patched.some(({ now, next }) => next !== null && !isSameTake(now, next));

  const all = draft.kind === "all";
  const parsed = updateLimitSchema.safeParse(toLimit(draft));
  const ready = (all || parsed.success) && !empty;
  // Say what's wrong only once there's something to check.
  const typed = all ? false : draft.kind === "newest" ? draft.count !== "other" || draft.other.trim() !== "" : draft.from.trim() !== "" || draft.to.trim() !== "";
  const problem = !parsed.success && typed ? (parsed.error.issues[0]?.message ?? "Check the limits.") : undefined;
  const back = () => (router.canGoBack() ? router.back() : router.replace("/"));

  async function start() {
    if (blocked) return pc.say(blocked, true);
    if (!ready || names.length === 0) return;
    const asked = {
      ...(!all && parsed.success ? { limit: parsed.data } : {}),
      ...(changed ? { take: { ...take, ...(once ? { once } : {}) } } : {}),
    };
    const ask = one !== null && draft.ask && canAsk(draft);
    const answer = await pc.perform<{ runId: string | null; started?: number; skipped?: number }>("update", async (session) => {
      if (here) {
        const { ids, started, skipped } = await updateOnPhone(names, asked);
        return { runId: ids[0] ?? null, started, skipped };
      }
      try {
        const done = await act(session, one === null ? { action: "accounts.update", accounts: names, ...asked } : { action: "account.update", account: one, ...asked });
        return { runId: typeof done.runId === "string" ? done.runId : null, started: done.started, skipped: done.skipped };
      } catch (error) {
        // An older PC refuses the field it doesn't know.
        if (error instanceof ApiError && /unrecognized/i.test(error.message)) throw new Error(OLD_PC);
        throw error;
      }
    });
    if (!answer) return;
    if (one === null) {
      if ((answer.started ?? 0) === 0) return pc.say((here ? updatedHereMessage : updatedAllMessage)(answer.started, answer.skipped));
    } else if (answer.runId === null) return pc.say(`This phone is updating ${one} already.`);
    last = draft;
    if (ask && answer.runId !== null) addFirstFileAsk(answer.runId, one, here);
    back();
  }

  /** Keeps the choice for later updates and starts none. Only the PC can: a phone keeps it with its download. */
  async function keepOnly() {
    if (blocked) return pc.say(blocked, true);
    if (await pc.perform("take", (session) => act(session, { action: "accounts.take", accounts: names, take }))) back();
  }

  return (
    <Screen header={<Header back={{ label: one ?? "Library", onPress: back }} />} floating={<ProblemNotice message={pc.message} />}>
      <ScrollView
        contentContainerStyle={[styles.page, { paddingTop: top, paddingBottom: tabSpace + NOTICE_SPACE }]}
        keyboardShouldPersistTaps="handled"
        onScroll={onScroll}
        scrollEventThrottle={16}
      >
        <LargeTitle title="Update with limits" subtitle={whom} inset={false} />

        {takes.length > 0 ? <TakeGroup takes={takes} patch={take} onPatch={setTake} /> : null}
        {changed ? (
          <Group>
            <SwitchRow
              label="Only this time"
              hint={once ? "Later updates get what they got before." : "Later updates get the same, automatic ones too."}
              value={once}
              onChange={setOnce}
            />
          </Group>
        ) : null}

        <Group title="How far back">
          <StackedRow label="Get">
            <Segmented label="Get" value={draft.kind} options={KINDS} dense stretch onChange={(kind) => patch({ kind })} />
          </StackedRow>
          {all ? null : draft.kind === "newest" ? (
            <>
              <StackedRow label="Files">
                <Segmented label="Files" value={draft.count} options={COUNTS} dense stretch onChange={(count) => patch({ count })} />
              </StackedRow>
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
          {one !== null && canAsk(draft) ? (
            <SwitchRow label="Ask me after the first file" hint="Then choose to stop there or keep going." value={draft.ask} onChange={(ask) => patch({ ask })} />
          ) : null}
        </Group>

        <Text style={[type.small, styles.note, { color: colors.ink2 }]}>
          {all
            ? "Everything new since the last update, as Update gets it."
            : draft.kind === "newest"
            ? "Counts the newest files on the account, including ones already here. Photos and videos are fetched in separate steps, so each step can take this many."
            : draft.kind === "since"
              ? "Gets every post from that day up to today. Files already here are skipped."
              : "Leave one date empty to keep that end open. Files already here are skipped."}
        </Text>

        <View style={styles.actions}>
          <PrimaryButton
            label={all || !parsed.success ? "Update" : `Update ${describeUpdateLimit(parsed.data)}`}
            busy={pc.busy === "update"}
            disabled={!ready || pc.busy !== null || blocked !== null}
            onPress={() => void start()}
          />
          {changed && !once && !here ? <SecondaryButton label="Save for later updates only" busy={pc.busy === "take"} disabled={pc.busy !== null || blocked !== null || empty} onPress={() => void keepOnly()} /> : null}
          {empty ? <Text style={[type.small, { color: colors.danger }]}>{NOTHING_TAKEN}</Text> : null}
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
