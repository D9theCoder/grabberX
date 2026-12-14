import { router, useLocalSearchParams } from "expo-router";
import { useRef, useState } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, View } from "react-native";
import type { ScrollViewInstance } from "react-native";
import { formatCount } from "@grabberx/shared/lib/format";
import { phoneForbiddenMessage } from "@grabberx/shared/lib/mobile-actions";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import { act, fetchRun, stopOwnRun } from "../../../core/api";
import { ACTIVE_POLL_MS, elapsedOf, IDLE_POLL_MS, needs, runLine, stopLabel, stopMethod } from "../../../core/runs";
import { Progress, Status } from "../../../runs/run-parts";
import { useLibrary } from "../../../state/library-context";
import { useAct, usePc } from "../../../state/use-pc";
import { confirm } from "../../../ui/overlays";
import { Notice, PrimaryButton, SecondaryButton, TextButton } from "../../../ui/controls";
import { GlassRow } from "../../../ui/glass";
import { Disclosure, Group, Row } from "../../../ui/group";
import { Header, LargeTitle } from "../../../ui/header";
import { MoreIcon } from "../../../ui/icons";
import { AlbumIcon, BinIcon, HaltIcon, ReloadIcon } from "../../../ui/menu-icons";
import { Menu } from "../../../ui/overlays";
import { NOTICE_SPACE, ProblemNotice } from "../../../ui/bars";
import { Screen, useTopSpace } from "../../../ui/screen";
import { SheetHeading, SheetRow } from "../../../ui/overlays";
import { useTabScroll, useTabSpace } from "../../../ui/tab-space";
import { space, type, useColors, useShape } from "../../../ui/theme";
import { Text } from "../../../ui/text";

export default function RunScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { access } = useLibrary();
  const colors = useColors();
  const shape = useShape();
  const tabSpace = useTabSpace();
  const top = useTopSpace();
  const onScroll = useTabScroll();
  const pc = useAct();
  const [menu, setMenu] = useState(false);
  const log = useRef<ScrollViewInstance>(null);
  const detail = usePc(
    `run:${id}`,
    (session) => fetchRun(session, id),
    (data) => (data === undefined ? IDLE_POLL_MS : data && isActiveStatus(data.run.status) ? ACTIVE_POLL_MS : null),
  );
  const back = () => router.dismissTo("/history");

  const run = detail.data?.run;
  const active = run ? isActiveStatus(run.status) : false;
  const method = run ? stopMethod(run, access) : null;
  const canOpen = run?.status === "done" && !run.simulate;
  const busy = pc.busy !== null;

  async function stop() {
    if (!run || !method) return;
    await pc.perform<unknown>("stop", (session) =>
      method === "manage" ? act(session, { action: "run.stop", runId: run.id }) : stopOwnRun(session, run.id),
    );
    void detail.reload();
  }

  async function again() {
    if (!run) return;
    const done = await pc.perform("again", (session) => act(session, { action: "run.again", runId: run.id }));
    if (done?.runId) router.push({ pathname: "/history/[id]", params: { id: done.runId } });
  }

  function remove() {
    if (!run) return;
    confirm({
      title: "Delete this run?",
      body: "Its record and log leave History on the PC. Downloaded files stay in the library.",
      action: "Delete",
      onConfirm: () =>
        void pc.perform("delete", (session) => act(session, { action: "run.delete", runId: run.id })).then((done) => {
          if (done) back();
        }),
    });
  }

  const openAlbum = () => router.push({ pathname: "/account/[name]", params: { name: run!.account } }, { withAnchor: true });
  const choose = (press: () => void) => () => {
    setMenu(false);
    press();
  };

  return (
    <Screen
      header={
        <Header back={{ label: "History", onPress: back }}>
          {run ? <TextButton menu accessibilityLabel="Run options" icon={<MoreIcon color={colors.accent} />} onPress={() => setMenu(true)} /> : null}
        </Header>
      }
      floating={<ProblemNotice message={pc.message ?? (run && detail.error ? { text: detail.error, danger: true } : null)} />}
    >
      {!run ? (
        <View style={[styles.page, { paddingTop: top }]}>
          {detail.data === null ? (
            <Text style={[type.body, { color: colors.ink2 }]}>That run is no longer in History.</Text>
          ) : detail.error ? (
            <Notice text={detail.error} action="Try again" onAction={() => void detail.reload()} />
          ) : (
            <ActivityIndicator color={colors.accent} />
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
            <Status state={run.status} detail={elapsedOf(run)} />
            <Text style={[type.small, { color: colors.ink2 }]}>{runLine(run, detail.at)}</Text>
          </View>

          {detail.data!.outcome ? <Notice text={detail.data!.outcome.text} danger={detail.data!.outcome.tone === "danger"} /> : null}

          <View style={[styles.counts, { backgroundColor: colors.sunken, borderRadius: shape.group }]}>
            <Count value={run.counts.saved} label="saved" />
            <Count value={run.counts.skipped} label="skipped" muted />
            <Count value={run.counts.failed} label={run.counts.failed > 0 ? "✕ failed" : "failed"} danger={run.counts.failed > 0} />
          </View>
          <Progress run={run} />

          <GlassRow>
            <View style={styles.buttons}>
              {active ? (
                <SecondaryButton
                  danger
                  label={pc.busy === "stop" || run.status === "stopping" ? "Stopping…" : stopLabel(run)}
                  disabled={!method || busy || pc.away}
                  onPress={() => void stop()}
                  style={styles.button}
                />
              ) : (
                <PrimaryButton
                  label={pc.busy === "again" ? "Queuing…" : "Run again"}
                  disabled={!access.canDownload || busy}
                  onPress={() => void again()}
                  style={styles.button}
                />
              )}
              {canOpen ? <SecondaryButton label="Open album" onPress={openAlbum} style={styles.button} /> : null}
            </View>
          </GlassRow>
          {/* Two lines are kept, with or without something to say. */}
          <Text numberOfLines={3} style={[type.small, styles.why, { color: colors.ink2 }]}>
            {pc.away
              ? ""
              : active && !method && run.status !== "stopping"
                ? phoneForbiddenMessage("canManageRuns")
                : !active && !access.canDownload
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
            <Text accessibilityRole="header" style={[type.label, styles.logTitle, { color: colors.ink }]}>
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
                  {detail.data!.log.length === 1 ? "The last line." : `The last ${formatCount(detail.data!.log.length)} lines.`} The full log is on the
                  PC.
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
              disabled={!method || busy || pc.away}
              hint={method || run.status === "stopping" ? null : needs("canManageRuns")}
              onPress={choose(() => void stop())}
            />
          ) : (
            <SheetRow
              label="Run again"
              icon={ReloadIcon}
              disabled={!access.canDownload || busy || pc.away}
              hint={access.canDownload ? null : needs("canDownload")}
              onPress={choose(() => void again())}
            />
          )}
          {canOpen ? <SheetRow label="Open album" icon={AlbumIcon} onPress={choose(openAlbum)} /> : null}
          <SheetRow
            label="Delete from History"
            icon={BinIcon}
            danger
            disabled={active || !access.canManageRuns || busy || pc.away}
            hint={active ? "Stop it first." : access.canManageRuns ? null : needs("canManageRuns")}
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
