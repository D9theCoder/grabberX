import { FlashList } from "@shopify/flash-list";
import { useState } from "react";
import type { ComponentType } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { formatCount } from "@grabberx/shared/lib/format";
import type { PhoneAction, PhonePermission } from "@grabberx/shared/lib/mobile-actions";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import { act, fetchHistory } from "../../../core/api";
import type { ActionDone } from "../../../core/api";
import {
  clearedMessage,
  filterRuns,
  HISTORY_FILTERS,
  historyRows,
  historySummary,
  retriedMessage,
  stoppedMessage,
  unqueuedMessage,
  whyNot,
} from "../../../core/runs";
import { mergeRuns, phoneRuns } from "../../../core/phone-runs";
import { RunRow } from "../../../runs/run-parts";
import { usePhone } from "../../../state/phone";
import { useLibrary } from "../../../state/library-context";
import { useAct, usePc } from "../../../state/use-pc";
import { openScreen } from "../../../ui/go";
import { afterClosing, confirm, Menu, SheetHeading, SheetRow } from "../../../ui/overlays";
import { Notice, TextButton } from "../../../ui/controls";
import { Header, LargeTitle } from "../../../ui/header";
import { MoreIcon } from "../../../ui/icons";
import { AllRunsIcon, BinIcon, DequeueIcon, FailedIcon, FinishedIcon, HaltIcon, ReloadIcon, RunningIcon } from "../../../ui/menu-icons";
import type { IconProps } from "../../../ui/icons";
import { useHeadingCase } from "../../../ui/look";
import { NOTICE_SPACE, ProblemNotice } from "../../../ui/bars";
import { Screen, usePullRefresh, useTopSpace } from "../../../ui/screen";
import { useTabScroll, useTabSpace } from "../../../ui/tab-space";
import { space, type, useColors } from "../../../ui/theme";
import { Text } from "../../../ui/text";

/** The most failed runs the PC takes in one retry. */
const RETRY_LIMIT = 200;

const FILTER_ICONS = { all: AllRunsIcon, active: RunningIcon, failed: FailedIcon, finished: FinishedIcon };

export default function HistoryScreen() {
  const { access, prefs, setHistoryFilter } = useLibrary();
  const colors = useColors();
  const tabSpace = useTabSpace();
  const top = useTopSpace();
  const onScroll = useTabScroll();
  const heading = useHeadingCase();
  const pc = useAct();
  const [menu, setMenu] = useState(false);
  const history = usePc("history", fetchHistory, (data) => (data?.runs.some((run) => isActiveStatus(run.status)) ? 3000 : 15_000));

  const pullToRefresh = usePullRefresh(history.reload);

  const { state: phone } = usePhone();
  const runs = mergeRuns(history.data?.runs ?? [], phone ? phoneRuns(phone) : [], phone?.jobs ?? []);
  const pcRuns = history.data?.runs ?? [];
  /** Something to show, from the PC or from this phone. */
  const known = history.data !== undefined || runs.length > 0;
  const now = history.at || Date.now();
  const total = history.data?.total;
  const filter = prefs.historyFilter;
  const visible = filterRuns(runs, filter);
  // What the menu does, it does on the PC.
  const active = filterRuns(pcRuns, "active");
  const queued = pcRuns.filter((run) => run.status === "queued");
  const failed = filterRuns(pcRuns, "failed");
  const finished = filterRuns(pcRuns, "finished").length;

  async function perform(action: PhoneAction, done: (answer: ActionDone) => string) {
    await pc.perform(action.action, (session) => act(session, action), done);
    void history.reload();
  }

  /** One of the menu's actions: why it is off, and what pressing it does. */
  function row(
    label: string,
    permission: PhonePermission,
    nothing: boolean,
    press: () => void,
    options: { danger?: boolean; icon?: ComponentType<IconProps> } = {},
  ) {
    return (
      <SheetRow
        label={label}
        disabled={nothing || pc.busy !== null || pc.away || !access[permission]}
        hint={whyNot(pc.away, access, permission)}
        onPress={afterClosing(() => setMenu(false))(press)}
        {...options}
      />
    );
  }

  return (
    <Screen
      header={
        <Header>
          <TextButton menu accessibilityLabel="History options" icon={<MoreIcon color={colors.accent} />} onPress={() => setMenu(true)} />
        </Header>
      }
      floating={<ProblemNotice message={pc.message ?? (known && history.error && !pc.away ? { text: history.error, danger: true } : null)} />}
    >
      <FlashList
        onScroll={onScroll}
        scrollEventThrottle={16}
        data={historyRows(visible, now)}
        keyExtractor={(item) => item.key}
        getItemType={(item) => item.type}
        contentContainerStyle={{ paddingHorizontal: space.screen, paddingBottom: tabSpace + NOTICE_SPACE }}
        refreshControl={pullToRefresh}
        ListHeaderComponent={
          <View style={{ paddingTop: top }}>
            <LargeTitle title="History" subtitle={known ? historySummary(runs, filter) : " "} inset={false} />
            {total != null && total > pcRuns.length ? (
              <Text style={[type.small, styles.note, { color: colors.ink2 }]}>
                The newest {formatCount(pcRuns.length)} of {formatCount(total)} runs. The rest are on the PC.
              </Text>
            ) : null}
            {history.data && total === null ? (
              <Text style={[type.small, styles.note, { color: colors.ink2 }]}>Only the newest runs could be read. The rest are on the PC.</Text>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          known ? (
            <Text style={[type.body, styles.empty, { color: colors.ink2 }]}>
              {runs.length === 0 ? "No runs yet. Start one from Download." : "No runs match. Choose All runs in the menu."}
            </Text>
          ) : history.error ? (
            <Notice text={history.error} action="Try again" onAction={() => void history.reload()} />
          ) : (
            <ActivityIndicator color={colors.accent} style={styles.empty} />
          )
        }
        renderItem={({ item }) =>
          item.type === "day" ? (
            <Text accessibilityRole="header" style={[type.label, styles.day, { color: colors.ink }]}>
              {heading(item.title)}
            </Text>
          ) : (
            <RunRow
              run={item.run}
              now={now}
              first={item.first}
              last={item.last}
              onPress={() => openScreen({ pathname: "/history/[id]", params: { id: item.run.id } })}
            />
          )
        }
      />

      <Menu open={menu} onClose={() => setMenu(false)}>
        <SheetHeading>Show</SheetHeading>
        {HISTORY_FILTERS.map(({ value, label }) => (
          <SheetRow
            key={value}
            label={label}
            icon={FILTER_ICONS[value]}
            checked={filter === value}
            onPress={() => {
              setHistoryFilter(value);
              setMenu(false);
            }}
          />
        ))}
        <SheetHeading>Runs</SheetHeading>
        {row(
          failed.length > 0 ? `Retry failed (${formatCount(failed.length)})` : "Retry failed",
          "canDownload",
          failed.length === 0,
          () =>
            void perform({ action: "runs.retryFailed", runIds: failed.slice(0, RETRY_LIMIT).map((run) => run.id) }, (done) =>
              retriedMessage(done.started, done.skipped),
            ),
          { icon: ReloadIcon },
        )}
        {row(
          "Stop all runs",
          "canManageRuns",
          active.length === 0,
          () => void perform({ action: "runs.stopAll" }, (done) => stoppedMessage(done.count)),
          { danger: true, icon: HaltIcon },
        )}
        {row(
          "Clear the queue",
          "canManageRuns",
          queued.length === 0,
          () => void perform({ action: "runs.clearQueue" }, (done) => unqueuedMessage(done.count)),
          { icon: DequeueIcon },
        )}
        {row(
          "Clear finished runs",
          "canManageRuns",
          finished === 0,
          () =>
            confirm({
              title: "Clear finished runs?",
              body: "Their records and logs leave History on the PC. Downloaded files stay in the library.",
              action: "Clear",
              onConfirm: () => void perform({ action: "runs.clearHistory" }, (done) => clearedMessage(done.count)),
            }),
          { danger: true, icon: BinIcon },
        )}
      </Menu>
    </Screen>
  );
}

const styles = StyleSheet.create({
  note: { paddingBottom: space.medium },
  empty: { paddingVertical: 24 },
  day: { fontWeight: "600", paddingHorizontal: 14, paddingTop: space.medium, paddingBottom: 6 },
});
