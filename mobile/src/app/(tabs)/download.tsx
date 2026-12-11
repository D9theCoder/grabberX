import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { DATE_OPTIONS } from "@/lib/form-helpers";
import { isActiveStatus } from "@/lib/run-copy";
import { SITES, siteDef } from "@/lib/sites";
import type { AccountHint } from "@/lib/spec";
import {
  adoptDefaults,
  blockedReason,
  chooseDates,
  chooseSite,
  deriveForm,
  hintLine,
  newForm,
  queuedMessage,
  readAccount,
  typeAccount,
} from "../../core/download-form";
import type { RunDefaults } from "../../core/download-form";
import { fetchDownloads, fetchHint, fetchSettings, startRun } from "../../core/pc";
import { ACTIVE_POLL_MS, IDLE_POLL_MS, recentRuns } from "../../core/runs";
import { DownloadOptions } from "../../download/options";
import { RunRow } from "../../runs/run-parts";
import { useLibrary } from "../../state/library-context";
import { useAct, usePc } from "../../state/use-pc";
import { PrimaryButton, SecondaryButton, TextButton } from "../../ui/controls";
import { FieldRow, Group, Row, Segmented, SelectRow, SwitchRow } from "../../ui/group";
import { Header, LargeTitle } from "../../ui/header";
import { CloseIcon, MoreIcon, SearchIcon } from "../../ui/icons";
import { useHeadingCase } from "../../ui/look";
import { Menu } from "../../ui/menu";
import { Screen, useDockSpace, useTopSpace } from "../../ui/screen";
import { SheetHeading, SheetRow } from "../../ui/sheet";
import { useTabScroll } from "../../ui/tab-space";
import { space, type, useColors, useShape } from "../../ui/theme";
import { Text, TextInput } from "../../ui/text";

const HINT_DEBOUNCE_MS = 300;
/** Shown until the PC has said what it uses; nothing can be started before that. */
const UNKNOWN_DEFAULTS: RunDefaults = { defaultMedia: "all", cookies: { browser: "firefox" } };

export default function DownloadScreen() {
  const { session, access } = useLibrary();
  const colors = useColors();
  const shape = useShape();
  const top = useTopSpace();
  const dock = useDockSpace();
  const onScroll = useTabScroll();
  const heading = useHeadingCase();
  const pc = useAct();
  const [menu, setMenu] = useState(false);
  const [form, setForm] = useState(() => newForm(UNKNOWN_DEFAULTS));
  const [remoteHint, setRemoteHint] = useState<{ key: string; hint: AccountHint } | null>(null);
  /** How the last press of Preview or Download went, until the form changes. */
  const [said, setSaid] = useState(false);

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

  const { account } = readAccount(form);
  const site = siteDef(form.spec.site);
  const folder = form.folder.trim();
  const hintKey = `${form.spec.site}|${account}|${folder}`;
  const hint = account && remoteHint?.key === hintKey ? remoteHint.hint : null;
  const runsChanged = downloads.data?.runs.map((run) => `${run.id}${run.status}`).join();

  useEffect(() => {
    if (!account || !session) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      // The hint is a convenience; the PC checks the run again when it starts.
      void fetchHint(session, { site: form.spec.site, account, folder: folder || undefined }).then(
        (value) => !cancelled && setRemoteHint({ key: hintKey, hint: value }),
        () => {},
      );
    }, HINT_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // A run starting or ending changes what the PC says about its account.
  }, [session, form.spec.site, account, folder, hintKey, runsChanged]);

  const derived = deriveForm(form, hint, defaults);
  const canDownload = downloads.data?.canDownload ?? access.canDownload;
  const loadError = downloads.error ?? (settings.data ? null : settings.error);
  const reason = !settings.data || !downloads.data ? "Reading from the PC…" : blockedReason(form, derived, hint, canDownload);
  const off = reason !== null || loadError !== null || pc.busy !== null;
  const found = hintLine(hint, derived.accountError, new Date(downloads.at || Date.now()));
  const recent = recentRuns(downloads.data?.runs ?? []);
  const notice = said && pc.message ? pc.message : loadError ? { text: loadError, danger: true } : null;

  const change = (next: (current: typeof form) => typeof form) => {
    setSaid(false);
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
          <TextButton accessibilityLabel="Download options" icon={<MoreIcon color={colors.accent} />} onPress={() => setMenu(true)} />
        </Header>
      }
      // Under the form rather than in it, so the long Options section never hides the buttons.
      dock={{
        onLayout: dock.onLayout,
        content: (
          <>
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
            {/* One kept place, two lines high, for whatever there is to say. */}
            <Text
              accessibilityLiveRegion="polite"
              numberOfLines={2}
              style={[type.small, styles.status, { color: notice?.danger ? colors.danger : colors.ink2 }]}
            >
              {notice?.text ?? reason ?? ""}
            </Text>
          </>
        ),
      }}
    >
      <ScrollView
        contentContainerStyle={[styles.page, { paddingTop: top }, dock.space > 0 && { paddingBottom: dock.space + space.small }]}
        keyboardShouldPersistTaps="handled"
        onScroll={onScroll}
        scrollEventThrottle={16}
      >
        <LargeTitle
          title="Download"
          subtitle={downloads.data && !canDownload ? "Downloads are off for this phone." : "Runs on the PC and saves straight into your library."}
          inset={false}
        />

        <View style={styles.account}>
          <View
            style={[
              styles.field,
              { borderRadius: shape.field, backgroundColor: colors.sunken, borderColor: found?.tone === "danger" ? colors.danger : "transparent" },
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
            style={[type.small, styles.hint, { color: found?.tone === "danger" ? colors.danger : found?.tone === "warn" ? colors.warn : colors.ink2 }]}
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

        {form.spec.site === "x" && form.postId ? (
          <Group>
            <SwitchRow
              label="Only this post"
              hint={
                form.onlyPost
                  ? `Downloads post ${form.postId} only, into ${derived.folderName}/.`
                  : `Downloads every post from @${derived.account || "this account"}.`
              }
              value={form.onlyPost}
              onChange={(onlyPost) => change((current) => ({ ...current, onlyPost }))}
            />
          </Group>
        ) : null}

        <View>
          <View style={styles.recentHeading}>
            <Text accessibilityRole="header" style={[type.label, styles.strong, { color: colors.ink }]}>
              {heading(recent.active ? "Running now" : "Recent runs")}
            </Text>
            <TextButton label="See all" onPress={() => router.navigate("/history")} />
          </View>
          {recent.runs.length === 0 ? (
            <Text style={[type.body, { color: colors.ink2 }]}>{downloads.data ? "No downloads yet." : ""}</Text>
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
          icon={(color) => <CloseIcon color={color} size={20} />}
          onPress={() => {
            setMenu(false);
            change((current) => newForm(defaults, current.spec.site));
          }}
        />
      </Menu>
    </Screen>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: space.screen, paddingBottom: space.section, gap: space.screen },
  account: { gap: 6 },
  field: { height: 52, flexDirection: "row", alignItems: "center", gap: space.small, borderWidth: 2, paddingHorizontal: space.medium },
  input: { flex: 1, height: "100%", padding: 0 },
  hint: { height: 36, paddingHorizontal: space.medium },
  recentHeading: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingLeft: 14 },
  strong: { fontWeight: "600" },
  buttons: { flexDirection: "row", gap: space.medium },
  preview: { flex: 2, paddingHorizontal: space.small },
  download: { flex: 3 },
  status: { height: 36 },
});
