import { LinearGradient } from "expo-linear-gradient";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { PC_LIMITS_BEFORE } from "@grabberx/shared/lib/at-once";
import type { SiteId } from "@grabberx/shared/lib/spec";
import { MEDIA_OPTIONS } from "@grabberx/shared/lib/update-take";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import type { TextInputInstance } from "react-native";
import { DATE_OPTIONS } from "@grabberx/shared/lib/form-helpers";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import { linkProblem, openingText, OWNER_TEXT, shareLinkIn } from "@grabberx/shared/lib/open-link";
import { findSharedLink, readSharedLink } from "@grabberx/shared/lib/shared-link";
import { SITES, siteDef } from "@grabberx/shared/lib/sites";
import { CONTENT_LABELS, contentChoices, contentHint, toggled } from "@grabberx/shared/lib/stories";
import { personOf } from "@grabberx/shared/lib/typed-link";
import type { AccountHint } from "@grabberx/shared/lib/spec";
import {
  adoptDefaults,
  blockedReason,
  chooseDates,
  chooseSite,
  deriveForm,
  DOWNLOADS_OFF,
  DOWNLOADS_OFF_HOW,
  formOfAccount,
  hintLine,
  hintTarget,
  linkToOpenOf,
  PC_TOO_OLD_FOR_STORIES,
  newForm,
  openInForm,
  phoneHint,
  queuedMessage,
  readForm,
  specForOldPc,
  takeLink,
  typeAccount,
} from "../../core/download-form";
import type { HintLine, RunDefaults } from "../../core/download-form";
import { mergeRuns, phoneRuns } from "../../core/phone-runs";
import { hasGap, PHONE_SITES } from "@grabberx/shared/lib/phone-downloads";
import { cutoffSiteOf } from "@grabberx/shared/lib/twitter-id";
import { phoneDownloadsAvailable } from "../../../modules/phone-downloads";
import { downloadOnPhone, missingSignIn, usePhone } from "../../state/phone";
import { fetchDownloads, fetchHint, fetchSettings, startRun } from "../../core/api";
import { ACTIVE_POLL_MS, IDLE_POLL_MS, recentRuns, runsAsLastSeen } from "../../core/runs";
import { DownloadOptions } from "../../download/options";
import { RunRow } from "../../runs/run-parts";
import { useLibrary } from "../../state/library-context";
import { openLinkOnce } from "../../state/open-link";
import { shareTaken, useShare } from "../../state/share";
import { useAct, useKeptPc, usePc } from "../../state/use-pc";
import { NOTICE_SPACE, ProblemNotice } from "../../ui/bars";
import { PrimaryButton, SecondaryButton, TextButton, useFieldFill } from "../../ui/controls";
import { openScreen } from "../../ui/go";
import { FieldRow, Group, PageRow, Row, Segmented, SelectRow, SwitchRow, useHeadingColor } from "../../ui/group";
import { Header, LargeTitle } from "../../ui/header";
import { SearchIcon } from "../../ui/icons";
import { useHeadingCase, useLook } from "../../ui/look";
import { Sheet } from "../../ui/overlays";
import { Screen, useTopSpace } from "../../ui/screen";
import { useTabScroll, useTabSpace } from "../../ui/tab-space";
import { space, type, useColors, useShape } from "../../ui/theme";
import { Text, TextInput } from "../../ui/text";

const HINT_DEBOUNCE_MS = 300;
/** Shown until the PC has said what it uses; nothing can be started before that. */
const UNKNOWN_DEFAULTS: RunDefaults = { defaultMedia: "all", cookies: { browser: "firefox" } };

export default function DownloadScreen() {
  const { session, access, listing, offline } = useLibrary();
  const colors = useColors();
  const shape = useShape();
  const tabSpace = useTabSpace();
  const top = useTopSpace();
  const { glass } = useLook();
  const onScroll = useTabScroll();
  const heading = useHeadingCase();
  const headingColor = useHeadingColor();
  const pc = useAct();
  const phone = usePhone();
  /** Where it runs, once chosen by hand; until then this phone does it when the PC can't be reached. */
  const [chosen, setChosen] = useState<"pc" | "phone" | null>(null);
  const where = phoneDownloadsAvailable ? (chosen ?? (pc.away ? "phone" : "pc")) : "pc";
  const here = where === "phone";
  const [more, setMore] = useState(false);
  const field = useRef<TextInputInstance>(null);
  const [barHeight, setBarHeight] = useState(0);
  const [form, setForm] = useState(() => newForm(UNKNOWN_DEFAULTS));
  const [remoteHint, setRemoteHint] = useState<{ key: string; hint: AccountHint } | null>(null);
  /** How the last press of Preview or Download went, until the form changes. */
  const [said, setSaid] = useState(false);
  /** What was shared had no link in it; said until the form changes. */
  const [unread, setUnread] = useState(false);
  const shared = useShare();

  const settings = useKeptPc("settings", fetchSettings, (data) => (data ? null : IDLE_POLL_MS));
  const downloads = usePc("downloads", fetchDownloads, (data) =>
    data?.runs.some((run) => isActiveStatus(run.status)) ? ACTIVE_POLL_MS : IDLE_POLL_MS,
  );

  const defaults = settings.data?.settings ?? UNKNOWN_DEFAULTS;
  const adopted = useRef(UNKNOWN_DEFAULTS);
  useEffect(() => {
    const known = settings.data?.settings;
    if (!known) return;
    const previous = adopted.current;
    adopted.current = known;
    setForm((current) => adoptDefaults(current, previous, known));
  }, [settings.data]);

  // "Download with options" from the Library's list starts the form for that account, as the PC's does.
  const { account: wanted, site: wantedSite, asked, type: toType } = useLocalSearchParams<{ account?: string; site?: SiteId; asked?: string; type?: string }>();
  useEffect(() => {
    if (!asked || !wanted) return;
    setSaid(false);
    setUnread(false);
    const own = (phone.state?.jobs ?? []).filter((job) => job.folder === wanted).map((job) => job.spec);
    const plan = phone.accounts.find((entry) => entry.folder === wanted)?.spec;
    setForm(formOfAccount(defaults, wanted, wantedSite, plan ? [plan, ...own] : own));
  }, [asked]);

  // A share starts a fresh form; nothing is downloaded until Download is pressed.
  useEffect(() => {
    if (shared === null) return;
    shareTaken();
    const share = shareLinkIn(shared);
    const link = share ? readSharedLink(share) : findSharedLink(shared);
    setSaid(false);
    setUnread(link === null);
    if (link) setForm(takeLink(newForm(defaults), link));
  }, [shared]);

  const site = siteDef(readForm(form).spec.site);
  const tooOld = !here && access.tooOldForStories === true;
  const formTarget = hintTarget(form);
  const target = formTarget && tooOld ? specForOldPc(formTarget) : formTarget;
  const hintKey = target ? `${target.site}|${target.account}|${target.folder ?? ""}` : "";
  const pcHint = target && remoteHint?.key === hintKey ? remoteHint.hint : null;
  const hint = here ? phoneHint(target, listing, phone.accounts, phone.state?.jobs ?? []) : pcHint;
  const runsChanged = downloads.data?.runs.map((run) => `${run.id}${run.status}`).join();

  useEffect(() => {
    if (!target || !session || here) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      // The hint is a convenience; the PC checks the run again when it starts.
      void fetchHint(session, target).then(
        (value) => !cancelled && setRemoteHint({ key: hintKey, hint: value }),
        () => {},
      );
    }, HINT_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // The key says what `target` holds. A run starting or ending changes what the PC says about its account.
  }, [session, hintKey, runsChanged, here]);

  // A share link, or a post that names no account: the site is asked, and the form then shows what it said.
  const meant = readForm(form);
  const toOpen = linkToOpenOf(meant);
  const toOpenUrl = toOpen?.url ?? null;
  const [asking, setAsking] = useState<{ url: string; problem?: "gone" | "unreachable"; done?: true } | null>(null);
  useEffect(() => {
    if (toOpenUrl === null) return;
    let left = false;
    // A link typed by hand grows letter by letter.
    const timer = setTimeout(() => {
      setAsking({ url: toOpenUrl });
      void openLinkOnce(toOpenUrl).then((opened) => {
        if (left) return;
        setAsking(opened.ok ? { url: toOpenUrl, done: true } : { url: toOpenUrl, problem: opened.reason });
        if (opened.ok) setForm((current) => openInForm(current, toOpenUrl, opened.link));
      });
    }, HINT_DEBOUNCE_MS);
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, [toOpenUrl]);
  const reply = toOpen && asking?.url === toOpen.url ? asking : null;
  const linkLine: HintLine | null = !toOpen
    ? null
    : reply?.problem && toOpen.share
      ? { text: linkProblem(toOpen.url, reply.problem), tone: "danger" }
      : reply?.done || reply?.problem
        ? null
        : { text: toOpen.share ? openingText(toOpen.url) : OWNER_TEXT, tone: "quiet" };
  const linkBlocks = toOpen?.share === true && reply?.problem !== "unreachable" ? (linkLine?.text ?? null) : null;

  const derived = deriveForm(form, hint, defaults);
  const choices = derived.singlePost ? [] : contentChoices(meant.spec.site);
  // On this phone a missing sign-in is said under the account, where Download then asks for it.
  const hasSignIn = here || form.spec.advanced.cookies.browser !== "none";
  const canDownload = downloads.data?.canDownload ?? access.canDownload;
  /** Only the PC's own answer says so: until it has come, the form is shown as it always was. */
  const turnedOff = !here && downloads.data !== undefined && !canDownload;
  const loadError = here ? null : (downloads.error ?? (settings.data ? null : settings.error));
  const noSite = here && !PHONE_SITES.includes(meant.spec.site);
  const reason = here
    ? noSite || !phone.state
      ? "Not on this phone"
      : blockedReason(form, derived, hint, true)
    : !settings.data || !downloads.data
      ? "Reading from the PC…"
      : blockedReason(form, derived, hint, canDownload, tooOld);
  const off = reason !== null || linkBlocks !== null || loadError !== null || pc.busy !== null;
  const signIn = here && derived.account && !derived.accountError ? missingSignIn(derived.spec) : null;
  const folderProblem = derived.folderError ? `Folder name: ${derived.folderError}` : null;
  const found = folderProblem
    ? ({ text: folderProblem, tone: "danger" } as const)
    : offline
    ? ({ text: phoneDownloadsAvailable && here ? "You're offline. It starts once you're back online." : "You're offline. Downloads need a connection.", tone: "quiet" } as const)
    : noSite
    ? ({ text: `${site.label} only downloads on the PC.`, tone: "warn" } as const)
    : linkLine
      ? linkLine
    : signIn
      ? ({ text: `Not signed in to ${signIn.label}. Download opens sign-in.`, tone: "quiet" } as const)
      : hintLine(hint, derived.accountError, new Date(downloads.at || Date.now()));
  const recent = recentRuns(mergeRuns(downloads.data && runsAsLastSeen(downloads.data.runs, pc.away), phone.state ? phoneRuns(phone.state, phone.cleared) : [], phone.state?.jobs ?? []));
  let notice = said && pc.message ? pc.message : loadError ? { text: loadError, danger: true } : null;
  if (unread) notice = { text: "Nothing in what was shared looks like a link.", danger: true };
  const typed = form.accountInput.trim() !== "";
  const moreSummary = derived.changed > 0 ? `${derived.changed} changed` : "";

  // "Download an account" on the empty Library comes here to type. Anyone else sees the whole form first, with no keyboard over it.
  const wantsKeyboard = useRef<string | undefined>(undefined);
  useFocusEffect(
    useCallback(() => {
      if (toType && wantsKeyboard.current !== toType) {
        wantsKeyboard.current = toType;
        field.current?.focus();
      }
      const input = field.current;
      return () => input?.blur();
    }, [toType]),
  );

  const change = (next: (current: typeof form) => typeof form) => {
    setSaid(false);
    setUnread(false);
    setForm(next);
  };

  async function startHere(simulate: boolean): Promise<boolean> {
    const spec = { ...derived.spec, simulate, advanced: { ...derived.spec.advanced } };
    // Left to itself, "Stop when caught up" must not stop above a hole an earlier download left. Where a site lists the
    // newest posts first, `phoneJob` knows the hole and fills it.
    const runs = (phone.state?.jobs ?? []).filter((job) => job.folder.toLowerCase() === derived.folderName.toLowerCase() && !job.synced);
    if (form.caughtUpChoice === null && cutoffSiteOf(spec) === null && hasGap(runs, spec)) delete spec.advanced.abortAfterSkipped;
    return (await downloadOnPhone([spec])) > 0;
  }

  async function submit(simulate: boolean) {
    if (off) return;
    setSaid(true);
    await pc.perform(
      simulate ? "preview" : "download",
      (current) => (here ? startHere(simulate) : startRun(current, { ...(tooOld ? specForOldPc(derived.spec) : derived.spec), simulate }).then(() => true)),
      (started) => (!here ? queuedMessage(derived, simulate) : started ? `${queuedMessage(derived, simulate).replace(/\.$/, "")} on this phone.` : `This phone is downloading ${derived.folderName} already.`),
    );
    if (!here) void downloads.reload();
  }

  return (
    <Screen
      keyboard
      header={
        <Header>
          {typed || derived.changed > 0 ? <TextButton label="Clear" accessibilityLabel="Clear the form" onPress={() => change((current) => newForm(defaults, current.spec.site))} /> : null}
        </Header>
      }
      floating={<ProblemNotice message={notice} above={turnedOff ? undefined : barHeight} />}
    >
      <View style={styles.fill}>
      <ScrollView
        contentContainerStyle={[styles.page, { paddingTop: top, paddingBottom: (turnedOff ? tabSpace : barHeight) + NOTICE_SPACE }]}
        keyboardShouldPersistTaps="handled"
        onScroll={onScroll}
        scrollEventThrottle={16}
      >
        <LargeTitle title="Download" subtitle={phoneDownloadsAvailable ? "Saves straight into your library." : "Runs on the PC and saves straight into your library."} inset={false} />

        {phoneDownloadsAvailable ? (
          <Group>
            <Row label="Run on" hint={here ? "Saved here, then sent to your PC." : "Your PC downloads it, whether or not this phone is on."}>
              <Segmented
                label="Run on"
                value={where}
                options={[
                  { value: "pc", label: "PC" },
                  { value: "phone", label: "This phone" },
                ]}
                onChange={(next) => {
                  setSaid(false);
                  setChosen(next);
                }}
              />
            </Row>
          </Group>
        ) : null}

        {turnedOff ? (
          <View style={[styles.off, { backgroundColor: colors.sunken, borderRadius: shape.group, paddingHorizontal: shape.rowPadding }]}>
            <Text style={[type.label, styles.strong, { color: colors.ink }]}>{DOWNLOADS_OFF}</Text>
            <Text style={[type.small, { color: colors.ink2 }]}>{DOWNLOADS_OFF_HOW}</Text>
          </View>
        ) : (
          <>
              <FieldBox
                danger={found?.tone === "danger"}
                message={
                  /* One line is kept inside the box from the first letter: the answer arrives after typing stops, and must not push the form down. */
                  typed || found ? (
                    <Text
                      accessibilityLiveRegion="polite"
                      numberOfLines={2}
                      style={[type.small, styles.hint, { color: found?.tone === "danger" ? colors.danger : found?.tone === "warn" ? colors.warn : colors.ink2 }]}
                    >
                      {found?.text ?? " "}
                    </Text>
                  ) : null
                }
              >
                <SearchIcon color={colors.ink2} size={18} />
                {site.prefix && form.accountInput && !form.accountInput.includes("/") ? <Text style={[type.body, { color: colors.ink2 }]}>{site.prefix}</Text> : null}
                <TextInput
                  ref={field}
                  accessibilityLabel={meant.spec.site === "url" ? "Page URL" : "Account"}
                  placeholder={meant.spec.site === "url" ? "Link" : "Username or link"}
                  placeholderTextColor={colors.ink2}
                  value={form.accountInput}
                  onChangeText={(raw) => change((current) => typeAccount(current, raw))}
                  keyboardType={meant.spec.site === "url" ? "url" : "default"}
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="off"
                  returnKeyType="go"
                  onSubmitEditing={() => void submit(false)}
                  style={[type.body, styles.input, { color: colors.ink }]}
                />
                {site.beta ? <Text style={[type.small, { color: colors.ink2 }]}>beta</Text> : null}
              </FieldBox>

            {meant.link ? (
              <Group>
                {meant.link.account ? (
                  <SwitchRow
                    label="Only this post"
                    hint={
                      form.onlyPost
                        ? `Downloads this post only, into ${derived.folderName}/.`
                        : `Downloads every post from ${personOf(meant.link.account)}.`
                    }
                    value={form.onlyPost}
                    onChange={(onlyPost) => change((current) => ({ ...current, onlyPost }))}
                  />
                ) : (
                  <Row label="One post" hint={`Downloads this post only, into ${derived.folderName}/.`} />
                )}
              </Group>
            ) : null}

            <Group>
              <SelectRow
                label="Site"
                value={meant.spec.site}
                options={SITES.map((entry) => ({ value: entry.id, label: entry.label }))}
                onChange={(next) => change((current) => chooseSite(current, next))}
              />
              <Row label="Media">
                <Segmented
                  label="Media"
                  value={form.spec.media}
                  options={MEDIA_OPTIONS}
                  onChange={(media) => change((current) => ({ ...current, spec: { ...current.spec, media } }))}
                />
              </Row>
              {choices.length > 1
                ? choices.map((kind) => {
                    const on = derived.content.includes(kind);
                    const said = tooOld && kind !== "posts" ? { text: `${PC_TOO_OLD_FOR_STORIES}.`, warns: true } : contentHint(kind, meant.spec.site, hasSignIn);
                    return (
                      <SwitchRow
                        key={kind}
                        label={CONTENT_LABELS[kind]}
                        hint={said?.text}
                        tone={on && said?.warns ? "danger" : undefined}
                        value={on}
                        disabled={on ? derived.content.length === 1 : tooOld && kind !== "posts"}
                        onChange={(next) => change((current) => ({ ...current, content: toggled(derived.content, kind, next) }))}
                      />
                    );
                  })
                : null}
              <SelectRow
                label="Posted"
                hint={derived.dateError}
                tone="danger"
                value={form.datePreset}
                options={DATE_OPTIONS}
                onChange={(preset) => change((current) => chooseDates(current, preset, new Date()))}
              />
              {form.datePreset === "custom"
                ? DATE_FIELDS.map(([key, label]) => (
                    <FieldRow
                      key={key}
                      label={label}
                      placeholder="YYYY-MM-DD"
                      keyboard="numbers-and-punctuation"
                      value={form.spec[key] ?? ""}
                      onChange={(value) => change((current) => ({ ...current, spec: { ...current.spec, [key]: value || undefined } }))}
                    />
                  ))
                : null}
              <PageRow label="More options" value={moreSummary} onPress={() => setMore(true)} />
            </Group>

          </>
        )}

        <View>
          <View style={[styles.recentHeading, glass && styles.recentUnderGlass]}>
            <Text accessibilityRole="header" style={[type.label, styles.strong, { paddingLeft: shape.rowPadding, color: headingColor }]}>
              {heading(recent.active ? "Running now" : "Recent runs")}
            </Text>
            <TextButton label="See all" onPress={() => router.navigate("/history")} style={{ paddingRight: shape.rowPadding }} />
          </View>
          {recent.runs.length === 0 ? (
            <Text style={[type.body, { paddingHorizontal: shape.rowPadding, color: colors.ink2 }]}>{downloads.data || here ? "No downloads yet." : ""}</Text>
          ) : (
            recent.runs.map((run, index) => (
              <RunRow
                key={run.id}
                run={run}
                now={Math.max(downloads.at, phone.state ? Date.now() : 0)}
                first={index === 0}
                last={index === recent.runs.length - 1}
                onPress={() => openScreen({ pathname: "/history/[id]", params: { id: run.id } }, { withAnchor: true })}
              />
            ))
          )}
        </View>
      </ScrollView>
      {turnedOff ? null : (
        <View style={[styles.bar, { paddingBottom: tabSpace + space.small }]} onLayout={(event) => setBarHeight(event.nativeEvent.layout.height)} pointerEvents="box-none">
          <LinearGradient pointerEvents="none" colors={[`${colors.paper}00`, colors.paper] as const} style={styles.fade} />
          <View pointerEvents="none" style={[styles.ground, { backgroundColor: colors.paper }]} />
          <View style={styles.buttons}>
            <SecondaryButton main label="Preview files" busy={pc.busy === "preview"} disabled={off} onPress={() => void submit(true)} style={styles.preview} />
            <PrimaryButton main label={hint?.kind === "active" ? "Queue" : "Download"} busy={pc.busy === "download"} disabled={off} onPress={() => void submit(false)} style={styles.download} />
          </View>
        </View>
      )}
      </View>

      <Sheet open={more} onClose={() => setMore(false)}>
        <Text accessibilityRole="header" style={[type.title, styles.sheetTitle, { paddingHorizontal: space.screen + shape.rowPadding, color: colors.ink }]}>
          More options
        </Text>
        <View style={styles.sheet}>
          <DownloadOptions form={form} derived={derived} defaults={defaults} here={here} mostParallel={(access.limits ?? PC_LIMITS_BEFORE).parallel} onChange={change} />
        </View>
      </Sheet>
    </Screen>
  );
}

const FIELD_BORDER = 2;
const DATE_FIELDS = [
  ["dateFrom", "From"],
  ["dateTo", "To"],
] as const;

/** The box round the account and what is said about it: a fill, with a hairline edge in Liquid Glass. */
function FieldBox({ danger, message, children }: { danger: boolean; message: ReactNode; children: ReactNode }) {
  const colors = useColors();
  const shape = useShape();
  const { glass } = useLook();
  const painted = useFieldFill();
  const edge = glass && !danger ? painted : { backgroundColor: colors.sunken, borderColor: danger ? colors.danger : "transparent", borderWidth: FIELD_BORDER };
  // The thicker edge of an error grows outwards, so that nothing in the box or under it moves.
  const rest = glass ? painted.borderWidth : FIELD_BORDER;
  return (
    <View style={[{ borderRadius: shape.field, paddingHorizontal: shape.rowPadding - edge.borderWidth, marginVertical: rest - edge.borderWidth }, edge]}>
      <View style={styles.line}>{children}</View>
      {message}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: space.screen, gap: space.screen },
  off: { paddingVertical: space.screen, gap: space.tight },
  fill: { flex: 1 },
  line: { height: 52, flexDirection: "row", alignItems: "center", gap: space.small },
  input: { flex: 1, height: "100%", padding: 0 },
  // The field above it already has room under its words.
  hint: { marginTop: -space.tight, marginBottom: space.medium },
  fade: { position: "absolute", left: 0, right: 0, top: 0, height: space.screen },
  // Whole under the buttons: one that is off is see-through.
  ground: { position: "absolute", left: 0, right: 0, top: space.screen, bottom: 0 },
  bar: { position: "absolute", left: 0, right: 0, bottom: 0, paddingTop: space.screen, paddingHorizontal: space.screen },
  buttons: { flexDirection: "row", gap: space.medium },
  preview: { flex: 2, paddingHorizontal: space.small },
  download: { flex: 3 },
  sheetTitle: { paddingBottom: space.medium },
  sheet: { paddingHorizontal: space.screen, gap: space.screen },
  recentHeading: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  // Room for the shadow of the glass button.
  recentUnderGlass: { marginBottom: space.small },
  strong: { fontWeight: "600" },
});
