import { router, useLocalSearchParams } from "expo-router";
import type { SiteId } from "@grabberx/shared/lib/spec";
import { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { DATE_OPTIONS } from "@grabberx/shared/lib/form-helpers";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import { findSharedLink } from "@grabberx/shared/lib/shared-link";
import { SITES, siteDef } from "@grabberx/shared/lib/sites";
import type { AccountHint } from "@grabberx/shared/lib/spec";
import {
  accountName,
  adoptDefaults,
  blockedReason,
  chooseDates,
  chooseSite,
  deriveForm,
  DOWNLOADS_OFF,
  DOWNLOADS_OFF_HOW,
  hintLine,
  hintTarget,
  newForm,
  queuedMessage,
  takeLink,
  typeAccount,
} from "../../core/download-form";
import type { RunDefaults } from "../../core/download-form";
import { fetchDownloads, fetchHint, fetchSettings, startRun } from "../../core/api";
import { ACTIVE_POLL_MS, IDLE_POLL_MS, recentRuns } from "../../core/runs";
import { DownloadOptions } from "../../download/options";
import { RunRow } from "../../runs/run-parts";
import { useLibrary } from "../../state/library-context";
import { shareTaken, useShare } from "../../state/share";
import { useAct, usePc } from "../../state/use-pc";
import { NOTICE_SPACE, ProblemNotice } from "../../ui/bars";
import { PrimaryButton, SecondaryButton, TextButton } from "../../ui/controls";
import { GlassRow } from "../../ui/glass";
import { FieldRow, Group, Row, Segmented, SelectRow, SwitchRow } from "../../ui/group";
import { Header, LargeTitle } from "../../ui/header";
import { MoreIcon, SearchIcon } from "../../ui/icons";
import { EraseIcon } from "../../ui/menu-icons";
import { useHeadingCase } from "../../ui/look";
import { Menu } from "../../ui/overlays";
import { Screen, useTopSpace } from "../../ui/screen";
import { SheetHeading, SheetRow } from "../../ui/overlays";
import { useTabScroll, useTabSpace } from "../../ui/tab-space";
import { space, type, useColors, useShape } from "../../ui/theme";
import { Text, TextInput } from "../../ui/text";

const HINT_DEBOUNCE_MS = 300;
/** Shown until the PC has said what it uses; nothing can be started before that. */
const UNKNOWN_DEFAULTS: RunDefaults = { defaultMedia: "all", cookies: { browser: "firefox" } };

export default function DownloadScreen() {
  const { session, access } = useLibrary();
  const colors = useColors();
  const shape = useShape();
  const tabSpace = useTabSpace();
  const top = useTopSpace();
  const onScroll = useTabScroll();
  const heading = useHeadingCase();
  const pc = useAct();
  const [menu, setMenu] = useState(false);
  const [form, setForm] = useState(() => newForm(UNKNOWN_DEFAULTS));
  const [remoteHint, setRemoteHint] = useState<{ key: string; hint: AccountHint } | null>(null);
  /** How the last press of Preview or Download went, until the form changes. */
  const [said, setSaid] = useState(false);
  /** What was shared had no link in it; said until the form changes. */
  const [unread, setUnread] = useState(false);
  const shared = useShare();

  const settings = usePc("settings", fetchSettings, (data) => (data ? null : IDLE_POLL_MS));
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
  const { account: wanted, site: wantedSite, asked } = useLocalSearchParams<{ account?: string; site?: SiteId; asked?: string }>();
  useEffect(() => {
    if (!asked || !wanted) return;
    setSaid(false);
    setUnread(false);
    setForm({ ...newForm(defaults, wantedSite), accountInput: wanted });
  }, [asked]);

  // A share starts a fresh form; nothing is downloaded until Download is pressed.
  useEffect(() => {
    if (shared === null) return;
    shareTaken();
    const link = findSharedLink(shared);
    setSaid(false);
    setUnread(link === null);
    if (link) setForm(takeLink(newForm(defaults), link));
  }, [shared]);

  const site = siteDef(form.spec.site);
  const target = hintTarget(form);
  const hintKey = target ? `${target.site}|${target.account}|${target.folder ?? ""}` : "";
  const hint = target && remoteHint?.key === hintKey ? remoteHint.hint : null;
  const runsChanged = downloads.data?.runs.map((run) => `${run.id}${run.status}`).join();

  useEffect(() => {
    if (!target || !session) return;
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
  }, [session, hintKey, runsChanged]);

  const derived = deriveForm(form, hint, defaults);
  const canDownload = downloads.data?.canDownload ?? access.canDownload;
  /** Only the PC's own answer says so: until it has come, the form is shown as it always was. */
  const turnedOff = downloads.data !== undefined && !canDownload;
  const loadError = downloads.error ?? (settings.data ? null : settings.error);
  const reason = !settings.data || !downloads.data ? "Reading from the PC…" : blockedReason(form, derived, hint, canDownload);
  const off = reason !== null || loadError !== null || pc.busy !== null;
  const found = hintLine(hint, derived.accountError, new Date(downloads.at || Date.now()));
  const recent = recentRuns(downloads.data?.runs ?? []);
  let notice = said && pc.message ? pc.message : loadError ? { text: loadError, danger: true } : null;
  if (unread) notice = { text: "Nothing in what was shared looks like a link.", danger: true };
  // What the form's own lines don't say while Options is closed.
  const folderProblem = derived.folderError ? `Folder name: ${derived.folderError}` : null;

  const change = (next: (current: typeof form) => typeof form) => {
    setSaid(false);
    setUnread(false);
    setForm(next);
  };

  async function submit(simulate: boolean) {
    if (off) return;
    setSaid(true);
    await pc.perform(
      simulate ? "preview" : "download",
      (current) => startRun(current, { ...derived.spec, simulate }),
      () => queuedMessage(derived, simulate),
    );
    void downloads.reload();
  }

  return (
    <Screen
      keyboard
      header={
        <Header>
          <TextButton menu accessibilityLabel="Download options" icon={<MoreIcon color={colors.accent} />} onPress={() => setMenu(true)} />
        </Header>
      }
      floating={<ProblemNotice message={notice} />}
    >
      <ScrollView
        contentContainerStyle={[styles.page, { paddingTop: top, paddingBottom: tabSpace + NOTICE_SPACE }]}
        keyboardShouldPersistTaps="handled"
        onScroll={onScroll}
        scrollEventThrottle={16}
      >
        <LargeTitle title="Download" subtitle="Runs on the PC and saves straight into your library." inset={false} />

        {turnedOff ? (
          <View style={[styles.off, { backgroundColor: colors.sunken, borderRadius: shape.group, paddingHorizontal: shape.rowPadding }]}>
            <Text style={[type.label, styles.strong, { color: colors.ink }]}>{DOWNLOADS_OFF}</Text>
            <Text style={[type.small, { color: colors.ink2 }]}>{DOWNLOADS_OFF_HOW}</Text>
          </View>
        ) : (
          <>
            <View style={styles.account}>
              <View
                style={[
                  styles.field,
                  {
                    borderRadius: shape.field,
                    paddingHorizontal: shape.rowPadding - FIELD_BORDER,
                    backgroundColor: colors.sunken,
                    borderColor: found?.tone === "danger" ? colors.danger : "transparent",
                  },
                ]}
              >
                <SearchIcon color={colors.ink2} size={18} />
                {site.prefix && form.accountInput ? <Text style={[type.body, { color: colors.ink2 }]}>{site.prefix}</Text> : null}
                <TextInput
                  accessibilityLabel={form.spec.site === "url" ? "Page URL" : "Account"}
                  placeholder={form.spec.site === "url" ? "Link" : "Username or link"}
                  placeholderTextColor={colors.ink2}
                  value={form.accountInput}
                  onChangeText={(raw) => change((current) => typeAccount(current, raw))}
                  keyboardType={form.spec.site === "url" ? "url" : "default"}
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="off"
                  returnKeyType="go"
                  onSubmitEditing={() => void submit(false)}
                  style={[type.body, styles.input, { color: colors.ink }]}
                />
                {site.beta ? <Text style={[type.small, { color: colors.ink2 }]}>beta</Text> : null}
              </View>
              {/* Two lines are kept: the PC's answer arrives after typing stops, and must not push the form down. */}
              <Text
                accessibilityLiveRegion="polite"
                numberOfLines={2}
                style={[
                  type.small,
                  styles.hint,
                  { paddingHorizontal: shape.rowPadding, color: found?.tone === "danger" ? colors.danger : found?.tone === "warn" ? colors.warn : colors.ink2 },
                ]}
              >
                {found?.text ?? ""}
              </Text>
            </View>

            <Group>
              <SelectRow
                label="Site"
                value={form.spec.site}
                options={SITES.map((entry) => ({ value: entry.id, label: entry.label }))}
                onChange={(next) => change((current) => chooseSite(current, next))}
              />
              <Row label="Media">
                <Segmented
                  label="Media"
                  value={form.spec.media}
                  options={[
                    { value: "all", label: "All" },
                    { value: "images", label: "Photos" },
                    { value: "videos", label: "Videos" },
                  ]}
                  onChange={(media) => change((current) => ({ ...current, spec: { ...current.spec, media } }))}
                />
              </Row>
              <SelectRow
                label="Posted"
                hint={derived.dateError}
                tone="danger"
                value={form.datePreset}
                options={DATE_OPTIONS}
                onChange={(preset) => change((current) => chooseDates(current, preset, new Date()))}
              />
              {form.datePreset === "custom" ? (
                <FieldRow
                  label="From"
                  placeholder="YYYY-MM-DD"
                  keyboard="numbers-and-punctuation"
                  value={form.spec.dateFrom ?? ""}
                  onChange={(value) => change((current) => ({ ...current, spec: { ...current.spec, dateFrom: value || undefined } }))}
                />
              ) : null}
              {form.datePreset === "custom" ? (
                <FieldRow
                  label="To"
                  placeholder="YYYY-MM-DD"
                  keyboard="numbers-and-punctuation"
                  value={form.spec.dateTo ?? ""}
                  onChange={(value) => change((current) => ({ ...current, spec: { ...current.spec, dateTo: value || undefined } }))}
                />
              ) : null}
              <DownloadOptions form={form} derived={derived} defaults={defaults} onChange={change} />
            </Group>

            {form.link ? (
              <Group>
                {form.link.account ? (
                  <SwitchRow
                    label="Only this post"
                    hint={
                      form.onlyPost
                        ? `Downloads this post only, into ${derived.folderName}/.`
                        : `Downloads every post from ${accountName(form.link)}.`
                    }
                    value={form.onlyPost}
                    onChange={(onlyPost) => change((current) => ({ ...current, onlyPost }))}
                  />
                ) : (
                  <Row label="One post" hint={`Downloads this post only, into ${derived.folderName}/.`} />
                )}
              </Group>
            ) : null}

            <View style={styles.actions}>
              <GlassRow>
                <View style={styles.buttons}>
                  <SecondaryButton
                    label="Preview files"
                    busy={pc.busy === "preview"}
                    disabled={off}
                    onPress={() => void submit(true)}
                    style={styles.preview}
                  />
                  <PrimaryButton
                    label={hint?.kind === "active" ? "Queue" : "Download"}
                    busy={pc.busy === "download"}
                    disabled={off}
                    onPress={() => void submit(false)}
                    style={styles.download}
                  />
                </View>
              </GlassRow>
              {folderProblem ? (
                <Text accessibilityLiveRegion="polite" style={[type.small, { paddingHorizontal: shape.rowPadding, color: colors.danger }]}>
                  {folderProblem}
                </Text>
              ) : null}
            </View>
          </>
        )}

        <View>
          <View style={styles.recentHeading}>
            <Text accessibilityRole="header" style={[type.label, styles.strong, { paddingLeft: shape.rowPadding, color: colors.ink }]}>
              {heading(recent.active ? "Running now" : "Recent runs")}
            </Text>
            <TextButton label="See all" onPress={() => router.navigate("/history")} style={{ paddingRight: shape.rowPadding }} />
          </View>
          {recent.runs.length === 0 ? (
            <Text style={[type.body, { paddingHorizontal: shape.rowPadding, color: colors.ink2 }]}>{downloads.data ? "No downloads yet." : ""}</Text>
          ) : (
            recent.runs.map((run, index) => (
              <RunRow
                key={run.id}
                run={run}
                now={downloads.at}
                first={index === 0}
                last={index === recent.runs.length - 1}
                onPress={() => router.push({ pathname: "/history/[id]", params: { id: run.id } }, { withAnchor: true })}
              />
            ))
          )}
        </View>
      </ScrollView>

      <Menu open={menu} onClose={() => setMenu(false)}>
        <SheetHeading>Form</SheetHeading>
        <SheetRow
          label="Clear the form"
          icon={EraseIcon}
          onPress={() => {
            setMenu(false);
            change((current) => newForm(defaults, current.spec.site));
          }}
        />
      </Menu>
    </Screen>
  );
}

const FIELD_BORDER = 2;

const styles = StyleSheet.create({
  page: { paddingHorizontal: space.screen, gap: space.screen },
  off: { paddingVertical: space.screen, gap: space.tight },
  account: { gap: 6 },
  field: { height: 52, flexDirection: "row", alignItems: "center", gap: space.small, borderWidth: FIELD_BORDER },
  input: { flex: 1, height: "100%", padding: 0 },
  // Two lines, less what the page's gap already gives: the empty second line must not read as a hole.
  hint: { height: 36, marginBottom: -space.small },
  actions: { gap: space.small },
  buttons: { flexDirection: "row", gap: space.medium },
  preview: { flex: 2, paddingHorizontal: space.small },
  download: { flex: 3 },
  recentHeading: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  strong: { fontWeight: "600" },
});
