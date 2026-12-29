/**
 * Update settings, for one account or the chosen ones (`name`, with commas between them): what their updates get and how far
 * back they go, saved for later updates, used for one update now, or both. "Ask me after the first file" then asks to stop there or keep going.
 * The PC builds the update as usual and changes it; away from the PC this phone does the same with its own update.
 */
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { formatCount } from "@grabberx/shared/lib/format";
import type { Media } from "@grabberx/shared/lib/spec";
import { CONTENT_LABELS, contentChoices } from "@grabberx/shared/lib/stories";
import { NEWEST_FILE_CHOICES, updateLimitSchema } from "@grabberx/shared/lib/update-limits";
import type { UpdateLimit } from "@grabberx/shared/lib/update-limits";
import { contentOffered, isSameLimit, isSameTake, MEDIA, MEDIA_LABELS, NOTHING_TAKEN, patchedTake, sharedTake, TAKE_HINTS } from "@grabberx/shared/lib/update-take";
import type { AccountTake, TakePatch } from "@grabberx/shared/lib/update-take";
import { act, ApiError, fetchTakes } from "../../../core/api";
import { updatedAllMessage, updatedHereMessage, whyNot } from "../../../core/runs";
import { addFirstFileAsk } from "../../../state/first-file-ask";
import { useLibrary } from "../../../state/library-context";
import { takesOnPhone, updateOnPhone } from "../../../state/phone";
import { whyHere } from "../../../core/update-with";
import { useUpdatesHere } from "../../../state/use-updates-here";
import { useAct, usePc } from "../../../state/use-pc";
import { NOTICE_SPACE, ProblemNotice } from "../../../ui/bars";
import { PrimaryButton, SecondaryButton } from "../../../ui/controls";
import { FieldRow, Group, Segmented, StackedRow, SwitchRow } from "../../../ui/group";
import { Header, LargeTitle } from "../../../ui/header";
import { CheckIcon } from "../../../ui/icons";
import { useLook } from "../../../ui/look";
import { ReloadIcon } from "../../../ui/menu-icons";
import { SheetRow } from "../../../ui/overlays";
import { Screen, useTopSpace } from "../../../ui/screen";
import { SplitButton } from "../../../ui/split-button";
import { useTabScroll, useTabSpace } from "../../../ui/tab-space";
import { space, type, useColors } from "../../../ui/theme";
import { Text } from "../../../ui/text";

/** "all" is no limit: everything new. "now" leaves accounts with different limits as they are. */
type Kind = UpdateLimit["kind"] | "all" | "now";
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

const START: Draft = { kind: "all", count: "10", other: "", from: "", to: "", ask: true };

/** Opens on the limit the updates have now. */
function draftOf(limit: UpdateLimit | null | undefined): Draft {
  if (limit === undefined) return { ...START, kind: "now" };
  if (limit === null) return START;
  if (limit.kind === "newest") {
    const listed = COUNTS.find(({ value }) => value === String(limit.files));
    return { ...START, kind: "newest", count: listed?.value ?? "other", other: listed ? "" : String(limit.files) };
  }
  return { ...START, kind: limit.kind, from: limit.from ?? "", to: limit.kind === "between" ? (limit.to ?? "") : "" };
}

function toLimit(draft: Draft): unknown {
  if (draft.kind === "newest") return { kind: "newest", files: Number(draft.count === "other" ? draft.other : draft.count) };
  if (draft.kind === "since") return { kind: "since", from: draft.from.trim() };
  const from = draft.from.trim();
  const to = draft.to.trim();
  return { kind: "between", ...(from ? { from } : {}), ...(to ? { to } : {}) };
}

/** Asking after the first file means nothing when only one file is asked for. */
const canAsk = (draft: Draft) => draft.kind !== "all" && draft.kind !== "now" && !(draft.kind === "newest" && (draft.count === "1" || (draft.count === "other" && draft.other.trim() === "1")));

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
  const { material } = useLook();
  const pc = useAct();
  const { access, prefs } = useLibrary();
  const [edited, setDraft] = useState<Draft | null>(null);
  const [take, setTake] = useState<TakePatch>({});

  const here = useUpdatesHere();
  /** Only the PC keeps a choice for later updates. */
  const saveBlocked = whyNot(pc.away, access, "canDownload");
  const blocked = here ? null : saveBlocked;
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
  const saved = sharedTake(takes).limit;
  const draft = edited ?? (takes.length > 0 ? draftOf(saved) : START);
  const patch = (next: Partial<Draft>) => setDraft((current) => ({ ...(current ?? draft), ...next }));
  const all = draft.kind === "all" || draft.kind === "now";
  const parsed = updateLimitSchema.safeParse(toLimit(draft));
  const limit = !all && parsed.success ? parsed.data : undefined;
  // An older PC refuses a limit among what is saved, so it is only named where it changes.
  const newLimit = draft.kind !== "now" && (all || limit) && takes.some((now) => !isSameLimit(now.limit, limit));
  const wanted: TakePatch = { ...take, ...(newLimit ? { limit: limit ?? null } : {}) };
  const patched = takes.map((now) => ({ now, next: patchedTake(now.site, now, wanted) }));
  const empty = patched.some(({ next }) => next === null);
  const changed = patched.some(({ now, next }) => next !== null && !isSameTake(now, next));
  const ready = (all || parsed.success) && !empty;
  // Say what's wrong only once there's something to check.
  const typed = all ? false : draft.kind === "newest" ? draft.count !== "other" || draft.other.trim() !== "" : draft.from.trim() !== "" || draft.to.trim() !== "";
  const problem = !parsed.success && typed ? (parsed.error.issues[0]?.message ?? "Check the limits.") : undefined;
  const back = () => (router.canGoBack() ? router.back() : router.replace("/"));

  /** `once`: later updates stay as they were. */
  async function start(once: boolean) {
    if (blocked) return pc.say(blocked, true);
    if (!ready || names.length === 0) return;
    // For one update the limit is named by itself, which an older PC understands too.
    const { limit: _limit, ...rest } = wanted;
    const own: TakePatch = once && limit ? rest : wanted;
    const asked = {
      ...(limit ? { limit } : {}),
      ...(changed && Object.keys(own).length > 0 ? { take: { ...own, ...(once ? { once } : {}) } } : {}),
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
    if (ask && answer.runId !== null) addFirstFileAsk(answer.runId, one, here);
    back();
  }

  /** Keeps the choice for later updates and starts none. Only the PC can: a phone keeps it with its download. */
  async function keepOnly() {
    if (saveBlocked) return pc.say(saveBlocked, true);
    if (!ready) return;
    const done = await pc.perform("take", async (session) => {
      try {
        return await act(session, { action: "accounts.take", accounts: names, take: wanted });
      } catch (error) {
        if (error instanceof ApiError && /unrecognized/i.test(error.message)) throw new Error(OLD_PC);
        throw error;
      }
    });
    if (done) back();
  }

  return (
    <Screen header={<Header back={{ label: one ?? "Library", onPress: back }} />} floating={<ProblemNotice message={pc.message} />}>
      <ScrollView
        contentContainerStyle={[styles.page, { paddingTop: top, paddingBottom: tabSpace + NOTICE_SPACE }]}
        keyboardShouldPersistTaps="handled"
        onScroll={onScroll}
        scrollEventThrottle={16}
      >
        <LargeTitle title="Update settings" subtitle={whom} inset={false} />

        {takes.length > 0 ? <TakeGroup takes={takes} patch={take} onPatch={setTake} /> : null}
        <Group title="How far back">
          <StackedRow label="Get">
            <Segmented label="Get" value={draft.kind} options={saved === undefined && takes.length > 1 ? [{ value: "now", label: "As now" }, ...KINDS] : KINDS} dense stretch onChange={(kind) => patch({ kind })} />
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
            ? draft.kind === "now"
              ? "These accounts differ. Each keeps what it has."
              : "Everything new since the last update."
            : draft.kind === "newest"
            ? "Counts the newest files on the account, including ones already here. Photos and videos are fetched in separate steps, so each step can take this many."
            : draft.kind === "since"
              ? "Gets every post from that day up to today. Files already here are skipped."
              : "Leave one date empty to keep that end open. Files already here are skipped."}
        </Text>

        <View style={styles.actions}>
          {material ? (
            // One button for what is meant most, and the other two in its menu.
            <SplitButton
              size="medium"
              stretch
              label={here ? "Update" : "Save and update"}
              busy={pc.busy !== null}
              disabled={!ready || blocked !== null}
              onPress={() => void start(false)}
              menuDisabled={!ready || pc.busy !== null || (here && pc.away)}
              menuLabel="More ways to update"
              menu={(choose) => (
                <>
                  {here ? null : <SheetRow label="Update once" icon={ReloadIcon} disabled={blocked !== null} hint={blocked} onPress={choose(() => void start(true))} />}
                  <SheetRow label="Save" icon={CheckIcon} disabled={!changed || (here ? saveBlocked : blocked) !== null} hint={here ? saveBlocked : blocked} onPress={choose(() => void keepOnly())} />
                </>
              )}
            />
          ) : (
            <>
              {here ? (
                pc.away ? null : <SecondaryButton label="Save" busy={pc.busy === "take"} disabled={!ready || !changed || pc.busy !== null || saveBlocked !== null} onPress={() => void keepOnly()} />
              ) : (
                <View style={styles.pair}>
                  <SecondaryButton label="Update once" disabled={!ready || pc.busy !== null || blocked !== null} onPress={() => void start(true)} style={styles.half} />
                  <SecondaryButton label="Save" busy={pc.busy === "take"} disabled={!ready || !changed || pc.busy !== null || blocked !== null} onPress={() => void keepOnly()} style={styles.half} />
                </View>
              )}
              <PrimaryButton label={here ? "Update" : "Save and update"} busy={pc.busy === "update"} disabled={!ready || pc.busy !== null || blocked !== null} onPress={() => void start(false)} />
            </>
          )}
          {here ? null : <Text style={[type.small, { color: colors.ink2 }]}>Save sets this for later updates, automatic ones too. Update once uses it now and leaves later updates as they were.</Text>}
          {empty ? <Text style={[type.small, { color: colors.danger }]}>{NOTHING_TAKEN}</Text> : null}
          {blocked ? <Text style={[type.small, { color: colors.ink2 }]}>{blocked}</Text> : here ? <Text style={[type.small, { color: colors.ink2 }]}>{`${whyHere(prefs.updateWith)} How far back is for this update only${pc.away ? "" : ", unless you save it"}.`}</Text> : null}
        </View>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: space.screen, gap: space.section },
  note: { paddingHorizontal: space.tight },
  actions: { gap: space.small },
  pair: { flexDirection: "row", gap: space.small },
  half: { flex: 1 },
});
