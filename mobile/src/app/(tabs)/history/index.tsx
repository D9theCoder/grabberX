import { FlashList } from "@shopify/flash-list";
import { router } from "expo-router";
import { useState } from "react";
import type { ReactNode } from "react";
import { ActivityIndicator, RefreshControl, StyleSheet, View } from "react-native";
import { formatCount } from "@/lib/format";
import type { PhoneAction, PhonePermission } from "@/lib/mobile-actions";
import { isActiveStatus } from "@/lib/run-copy";
import { act, fetchHistory } from "../../../core/pc";
import type { ActionDone } from "../../../core/pc";
import {
  clearedMessage,
  filterRuns,
  HISTORY_FILTERS,
  historyRows,
  historySummary,
  needs,
  retriedMessage,
  stoppedMessage,
  unqueuedMessage,
} from "../../../core/runs";
import { RunRow } from "../../../runs/run-parts";
import { useLibrary } from "../../../state/library-context";
import { useAct, usePc } from "../../../state/use-pc";
import { confirm } from "../../../ui/confirm";
import { Notice, TextButton } from "../../../ui/controls";
import { Header, LargeTitle } from "../../../ui/header";
import { CloseIcon, ClockIcon, ListIcon, MoreIcon, RefreshIcon, StopIcon, TrashIcon } from "../../../ui/icons";
import { useHeadingCase } from "../../../ui/look";
import { Menu } from "../../../ui/menu";
import { NOTICE_SPACE, ProblemNotice } from "../../../ui/problem-notice";
import { Screen, useTopSpace } from "../../../ui/screen";
import { SheetHeading, SheetRow } from "../../../ui/sheet";
import { useTabScroll, useTabSpace } from "../../../ui/tab-space";
import { space, type, useColors } from "../../../ui/theme";
import { Text } from "../../../ui/text";

/** The most failed runs the PC takes in one retry. */
const RETRY_LIMIT = 200;

const FILTER_ICONS = { all: ListIcon, active: ClockIcon, failed: CloseIcon, finished: StopIcon };

export default function HistoryScreen() {
  const { access, prefs, setHistoryFilter } = useLibrary();
  const colors = useColors();
  const tabSpace = useTabSpace();
  const top = useTopSpace();
  const onScroll = useTabScroll();
  const heading = useHeadingCase();
  const pc = useAct();
  const [menu, setMenu] = useState(false);
  const [pulled, setPulled] = useState(false);
  const history = usePc("history", fetchHistory, (data) => (data?.runs.some((run) => isActiveStatus(run.status)) ? 3000 : 15_000));

  const runs = history.data?.runs ?? [];
  const total = history.data?.total;
  const filter = prefs.historyFilter;
  const visible = filterRuns(runs, filter);
  const active = filterRuns(runs, "active");
  const queued = runs.filter((run) => run.status === "queued");
  const failed = filterRuns(runs, "failed");
  const finished = filterRuns(runs, "finished").length;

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
    options: { danger?: boolean; last?: boolean; icon?: (color: string) => ReactNode } = {},
  ) {
    return (
      <SheetRow
        label={label}
        disabled={nothing || pc.busy !== null || pc.away || !access[permission]}
        hint={pc.away ? "Can't reach your PC." : access[permission] ? null : needs(permission)}
        onPress={() => {
          setMenu(false);
          press();
        }}
        {...options}
      />
    );
  }

  return (
    <Screen
      header={
        <Header>
          <TextButton accessibilityLabel="History options" icon={<MoreIcon color={colors.accent} />} onPress={() => setMenu(true)} />
        </Header>
      }
      floating={<ProblemNotice message={pc.message ?? (history.data && history.error ? { text: history.error, danger: true } : null)} />}
    >
      <FlashList
        onScroll={onScroll}
        scrollEventThrottle={16}
        data={historyRows(visible, history.at)}
        keyExtractor={(item) => item.key}
        getItemType={(item) => item.type}
        contentContainerStyle={{ paddingHorizontal: space.screen, paddingBottom: tabSpace + NOTICE_SPACE }}
        refreshControl={
          <RefreshControl
            refreshing={pulled}
            colors={[colors.accent]}
            progressViewOffset={top || undefined}
            onRefresh={() => {
              setPulled(true);
              void history.reload().finally(() => setPulled(false));
            }}
          />
        }
        ListHeaderComponent={
          <View style={{ paddingTop: top }}>
            <LargeTitle title="History" subtitle={history.data ? historySummary(runs, filter) : " "} inset={false} />
            {total != null && total > runs.length ? (
              <Text style={[type.small, styles.note, { color: colors.ink2 }]}>
                The newest {formatCount(runs.length)} of {formatCount(total)} runs. The rest are on the PC.
              </Text>
            ) : null}
            {history.data && total === null ? (
              <Text style={[type.small, styles.note, { color: colors.ink2 }]}>Only the newest runs could be read. The rest are on the PC.</Text>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          history.data ? (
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
              now={history.at}
              first={item.first}
              last={item.last}
              onPress={() => router.push({ pathname: "/history/[id]", params: { id: item.run.id } })}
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
            icon={(color) => {
              const Icon = FILTER_ICONS[value];
              return <Icon color={color} size={20} />;
            }}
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
          { icon: (color) => <RefreshIcon color={color} size={20} /> },
        )}
        {row(
          "Stop all runs",
          "canManageRuns",
          active.length === 0,
          () => void perform({ action: "runs.stopAll" }, (done) => stoppedMessage(done.count)),
          { danger: true, icon: (color) => <StopIcon color={color} size={20} /> },
        )}
        {row(
          "Clear the queue",
          "canManageRuns",
          queued.length === 0,
          () => void perform({ action: "runs.clearQueue" }, (done) => unqueuedMessage(done.count)),
          { icon: (color) => <CloseIcon color={color} size={20} /> },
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
          { danger: true, last: true, icon: (color) => <TrashIcon color={color} size={20} /> },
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
