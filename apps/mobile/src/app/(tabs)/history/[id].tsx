import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import type { ScrollViewInstance } from "react-native";
import { formatCount } from "@grabberx/shared/lib/format";
import { phoneForbiddenMessage } from "@grabberx/shared/lib/mobile-actions";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import { act, fetchRun, stopOwnRun } from "../../../core/api";
import type { RunDetail, Session } from "../../../core/api";
import { isPhoneRun, outcomeOf, phoneRuns, wantsBrowser } from "../../../core/phone-runs";
import { openAlbumFrom } from "../../../gallery/album-origin";
import { canReadPageOnPhone, readPhoneLog, stopPhoneJob } from "../../../../modules/phone-downloads";
import { clearPhoneRun, downloadFromPage, downloadOnPhone, usePhone } from "../../../state/phone";
import { ACTIVE_POLL_MS, AWAY, elapsedOf, IDLE_POLL_MS, LAST_SEEN, needs, runLine, runsAsLastSeen, stopLabel, stopMethod } from "../../../core/runs";
import { Progress, Status } from "../../../runs/run-parts";
import { keptAnswer } from "../../../state/kept-answers";
import { useLibrary } from "../../../state/library-context";
import { useAct, usePc } from "../../../state/use-pc";
import { openScreen } from "../../../ui/go";
import { afterClosing, confirm, Menu, SheetHeading, SheetRow } from "../../../ui/overlays";
import { Notice, PrimaryButton, SecondaryButton, TextButton } from "../../../ui/controls";
import { Disclosure, Group, Row, useHeadingColor } from "../../../ui/group";
import { Header, LargeTitle } from "../../../ui/header";
import { MoreIcon } from "../../../ui/icons";
import { AlbumIcon, BinIcon, HaltIcon, ReloadIcon } from "../../../ui/menu-icons";
import { NOTICE_SPACE, ProblemNotice } from "../../../ui/bars";
import { Screen, useTopSpace } from "../../../ui/screen";
import { useTabScroll, useTabSpace } from "../../../ui/tab-space";
import { space, type, useColors, useShape } from "../../../ui/theme";
import { Text } from "../../../ui/text";
import { Loading } from "../../../ui/loading";

export default function RunScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return isPhoneRun(id) ? <PhoneRun id={id} /> : <PcRun id={id} />;
}

/** A download this phone does itself. Everything about it is here, so the PC isn't asked. */
function PhoneRun({ id }: { id: string }) {
  const { state } = usePhone();
  const pc = useAct();
  const [log, setLog] = useState<string[] | null>(null);
  const job = state?.jobs.find((entry) => entry.id === id);
  const run = state && phoneRuns(state).find((entry) => entry.id === id);
  // Its counts change as it goes, and so does its log.
  const stamp = job && `${job.status}|${job.saved}|${job.skipped}|${job.failed}`;
  useEffect(() => {
    if (!stamp) return;
    let current = true;
    void readPhoneLog(id).then(
      (text) => current && setLog(text.split("\n").filter(Boolean).slice(-LOG_LINES)),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [id, stamp]);

  return (
    <RunView
      pc={pc}
      here
      detail={{
        data: !state ? undefined : run && job ? { run, outcome: outcomeOf(job), settings: [], log: log ?? [] } : null,
        error: null,
        at: Date.now(),
        reload: async () => {},
      }}
      can={{ stop: run != null && isActiveStatus(run.status) && run.status !== "stopping", again: true, remove: true }}
      whyNotRemove=""
      stop={() => void pc.perform("stop", () => stopPhoneJob(id))}
      again={() =>
        pc
          .perform("again", () => downloadOnPhone([job!.spec]), (started) => (started > 0 ? `Queued ${job!.folder} on this phone.` : `This phone is downloading ${job!.folder} already.`))
          .then(() => undefined)
      }
      openSite={
        job && canReadPageOnPhone && wantsBrowser(job)
          ? () =>
              void pc.perform("site", () => downloadFromPage(job.spec), (started) =>
                started === null ? "The site was closed before it was read." : started > 0 ? `Queued ${job.folder} on this phone.` : `This phone is downloading ${job.folder} already.`,
              )
          : undefined
      }
      remove={{
        body: "Its record and log leave this phone. Downloaded files stay in the library.",
        job: async () => {
          clearPhoneRun(id);
          return true;
        },
      }}
    />
  );
}

/** As many as the PC sends. */
const LOG_LINES = 200;

function PcRun({ id }: { id: string }) {
  const { access } = useLibrary();
  const pc = useAct();
  const asked = usePc(
    `run:${id}`,
    (session) => fetchRun(session, id),
    (data) => (data === undefined ? IDLE_POLL_MS : data && isActiveStatus(data.run.status) ? ACTIVE_POLL_MS : null),
  );
  // Its log and settings are on the PC. What History keeps of the run is shown without them.
  const detail = { ...asked, data: asked.data === undefined && pc.away ? keptDetail(id) : asked.data };
  const run = detail.data?.run;
  const method = run ? stopMethod(run, access) : null;

  async function stop() {
    if (!run || !method) return;
    await pc.perform<unknown>("stop", (session) =>
      method === "manage" ? act(session, { action: "run.stop", runId: run.id }) : stopOwnRun(session, run.id),
    );
    void detail.reload();
  }

  return (
    <RunView
      pc={pc}
      here={false}
      detail={detail}
      can={{ stop: method !== null, again: access.canDownload, remove: access.canManageRuns }}
      whyNotRemove={needs("canManageRuns")}
      stop={() => void stop()}
      again={async () => {
        const done = await pc.perform("again", (session) => act(session, { action: "run.again", runId: id }));
        if (done?.runId) openScreen({ pathname: "/history/[id]", params: { id: done.runId } });
      }}
      remove={{
        body: "Its record and log leave History on the PC. Downloaded files stay in the library.",
        job: (session) => act(session, { action: "run.delete", runId: id }),
      }}
    />
  );
}

function keptDetail(id: string): RunDetail | undefined {
  const run = keptAnswer("history")?.runs.find((entry) => entry.id === id);
  if (!run) return undefined;
  return { run, outcome: run.errorMessage ? { tone: run.status === "failed" ? "danger" : "info", text: run.errorMessage } : null, settings: [], log: null };
}

interface RunViewProps {
  pc: ReturnType<typeof useAct>;
  /** This phone does it, so nothing needs the PC. */
  here: boolean;
  detail: { data: RunDetail | null | undefined; error: string | null; at: number; reload: () => Promise<void> };
  can: { stop: boolean; again: boolean; remove: boolean };
  whyNotRemove: string;
  stop: () => void;
  again: () => Promise<void>;
  /** Shows the page to the person and downloads from there. */
  openSite?: () => void;
  remove: { body: string; job: (session: Session) => Promise<unknown> };
}

function RunView({ pc, here, detail, can, whyNotRemove, stop, again, openSite, remove: removal }: RunViewProps) {
  const colors = useColors();
  const shape = useShape();
  const tabSpace = useTabSpace();
  const top = useTopSpace();
  const onScroll = useTabScroll();
  const headingColor = useHeadingColor();
  const [menu, setMenu] = useState(false);
  const log = useRef<ScrollViewInstance>(null);
  const back = () => router.dismissTo("/history");

  const away = pc.away && !here;
  const run = detail.data ? runsAsLastSeen([detail.data.run], away)[0] : undefined;
  const active = run ? isActiveStatus(run.status) : false;
  const canOpen = run?.status === "done" && !run.simulate;
  const busy = pc.busy !== null;

  function remove() {
    if (!run) return;
    confirm({
      title: "Delete this run?",
      body: removal.body,
      action: "Delete",
      onConfirm: () =>
        void pc.perform("delete", removal.job).then((done) => {
          if (done) back();
        }),
    });
  }

  const openAlbum = () => openAlbumFrom("history", run!.account);
  const choose = afterClosing(() => setMenu(false));

  return (
    <Screen
      header={
        <Header back={{ label: "History", onPress: back }}>
          <TextButton menu accessibilityLabel="Run options" disabled={!run} icon={<MoreIcon color={run ? colors.accent : colors.ink3} />} onPress={() => setMenu(true)} />
        </Header>
      }
      floating={<ProblemNotice message={pc.message ?? (run && detail.error && !away ? { text: detail.error, danger: true } : null)} />}
    >
      {!run ? (
        <View style={[styles.page, { paddingTop: top }]}>
          {detail.data === null ? (
            <Text style={[type.body, { color: colors.ink2 }]}>That run is no longer in History.</Text>
          ) : detail.error ? (
            <Notice text={detail.error} action="Try again" onAction={() => void detail.reload()} />
          ) : (
            <Loading />
          )}
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={[styles.page, { paddingTop: top, paddingBottom: tabSpace + NOTICE_SPACE }]}
          onScroll={onScroll}
          scrollEventThrottle={16}
        >
          <View style={styles.titles}>
            <LargeTitle title={run.account} inset={false} />
            <Status state={run.status} detail={elapsedOf(run)} still={run.hold === LAST_SEEN} />
            <Text style={[type.small, { color: colors.ink2 }]}>{runLine(run, detail.at)}</Text>
          </View>

          {detail.data!.outcome ? <Notice text={detail.data!.outcome.text} danger={detail.data!.outcome.tone === "danger"} /> : null}

          <View style={[styles.counts, { backgroundColor: colors.sunken, borderRadius: shape.group }]}>
            <Count value={run.counts.saved} label="saved" />
            <Count value={run.counts.skipped} label="skipped" muted />
            <Count value={run.counts.failed} label={run.counts.failed > 0 ? "✕ failed" : "failed"} danger={run.counts.failed > 0} />
          </View>
          <Progress run={run} />

          <View style={styles.buttons}>
            {active ? (
              <SecondaryButton
                danger
                label={pc.busy === "stop" || run.status === "stopping" ? "Stopping…" : stopLabel(run)}
                disabled={!can.stop || busy || away}
                onPress={stop}
                style={styles.button}
              />
            ) : openSite ? (
              <>
                <PrimaryButton label="Open the site" disabled={busy} onPress={openSite} style={styles.button} />
                <SecondaryButton label={pc.busy === "again" ? "Queuing…" : "Run again"} disabled={!can.again || busy} onPress={() => void again()} style={styles.button} />
              </>
            ) : (
              <PrimaryButton
                label={pc.busy === "again" ? "Queuing…" : "Run again"}
                disabled={!can.again || busy || away}
                onPress={() => void again()}
                style={styles.button}
              />
            )}
            {canOpen ? <SecondaryButton label="Open album" onPress={openAlbum} style={styles.button} /> : null}
          </View>
          {/* Two lines are kept, with or without something to say. */}
          <Text numberOfLines={3} style={[type.small, styles.why, { color: colors.ink2 }]}>
            {away
              ? AWAY
              : active && !can.stop && run.status !== "stopping"
                ? phoneForbiddenMessage("canManageRuns")
                : !active && !can.again
                  ? phoneForbiddenMessage("canDownload")
                  : ""}
          </Text>

          {detail.data!.settings.length > 0 ? (
            <Group>
              <Disclosure label="Settings used">
                {detail.data!.settings.map(([term, value]) => (
                  <Row key={term} label={term} hint={value} />
                ))}
              </Disclosure>
            </Group>
          ) : null}

          <View style={styles.titles}>
            <Text accessibilityRole="header" style={[type.label, styles.logTitle, { color: headingColor }]}>
              Log
            </Text>
            {detail.data!.log?.length ? (
              <>
                <ScrollView
                  ref={log}
                  nestedScrollEnabled
                  style={[styles.log, { backgroundColor: colors.sunken, borderRadius: shape.group }]}
                  contentContainerStyle={styles.logLines}
                  // Starts at the newest line, as a terminal does.
                  onContentSizeChange={() => log.current?.scrollToEnd({ animated: false })}
                >
                  <Text selectable style={[styles.logText, { color: colors.ink2 }]}>
                    {detail.data!.log.join("\n")}
                  </Text>
                </ScrollView>
                <Text style={[type.small, { color: colors.ink2 }]}>
                  {detail.data!.log.length === 1 ? "The last line." : `The last ${formatCount(detail.data!.log.length)} lines.`}
                  {here ? "" : " The full log is on the PC."}
                </Text>
              </>
            ) : (
              <Text style={[type.small, { color: colors.ink2 }]}>
                {detail.data!.log ? "This run has no log yet." : "The log couldn't be read. It is on the PC."}
              </Text>
            )}
          </View>
        </ScrollView>
      )}

      {run ? (
        <Menu open={menu} onClose={() => setMenu(false)}>
          <SheetHeading>This run</SheetHeading>
          {active ? (
            <SheetRow
              label={stopLabel(run)}
              icon={HaltIcon}
              danger
              disabled={!can.stop || busy || away}
              hint={away ? AWAY : can.stop || run.status === "stopping" ? null : needs("canManageRuns")}
              onPress={choose(stop)}
            />
          ) : (
            <SheetRow
              label="Run again"
              icon={ReloadIcon}
              disabled={!can.again || busy || away}
              hint={away ? AWAY : can.again ? null : needs("canDownload")}
              onPress={choose(() => void again())}
            />
          )}
          {canOpen ? <SheetRow label="Open album" icon={AlbumIcon} onPress={choose(openAlbum)} /> : null}
          <SheetRow
            label="Delete from History"
            icon={BinIcon}
            danger
            disabled={active || !can.remove || busy || away}
            hint={away ? AWAY : active ? "Stop it first." : can.remove ? null : whyNotRemove}
            onPress={choose(remove)}
          />
        </Menu>
      ) : null}
    </Screen>
  );
}

function Count({ value, label, muted, danger }: { value: number; label: string; muted?: boolean; danger?: boolean }) {
  const colors = useColors();
  return (
    <View style={styles.count}>
      <Text style={[type.title, styles.numbers, { color: danger ? colors.danger : muted ? colors.ink2 : colors.ink }]}>{formatCount(value)}</Text>
      <Text style={[type.small, { color: danger ? colors.danger : colors.ink2 }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: space.screen, gap: space.section },
  titles: { gap: space.tight },
  counts: { flexDirection: "row", paddingHorizontal: 14, paddingVertical: space.medium },
  count: { flex: 1 },
  numbers: { fontVariant: ["tabular-nums"] },
  buttons: { flexDirection: "row", gap: space.small },
  button: { flex: 1 },
  why: { minHeight: 36, marginTop: -space.medium },
  logTitle: { fontWeight: "600", paddingHorizontal: 14 },
  log: { maxHeight: 360 },
  logLines: { padding: space.medium },
  logText: { fontFamily: "monospace", fontSize: 11, lineHeight: 16 },
});
