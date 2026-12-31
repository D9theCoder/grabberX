/**
 * Updates: everything about keeping accounts current in one place, as the PC's Updates menu in its sidebar. Check for
 * updates, which the PC does or this phone itself (`useUpdatesHere`), what is downloading now with its progress, the
 * accounts that have new posts, and the paused ones, which automatic updates and Update all skip. The Library's own rows
 * keep Update in their menus only.
 */
import { whyNotSet } from "../../../core/set-account";
import { askSetAccount } from "../../../gallery/set-account-sheet";
import { router } from "expo-router";
import { ScrollView, StyleSheet, View } from "react-native";
import { formatCount } from "@grabberx/shared/lib/format";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import { checkSummary, newFilesLabel, unknownGroups } from "@grabberx/shared/lib/update-check";
import { act, fetchDownloads } from "../../../core/api";
import { counted } from "../../../core/look";
import { mergeRuns, phoneRuns } from "../../../core/phone-runs";
import { ACTIVE_POLL_MS, IDLE_POLL_MS, recentRuns, runsGoingOn, updatedAllMessage, updatedHereMessage, whyNot, whyNotQueued } from "../../../core/runs";
import { whyHere } from "../../../core/update-with";
import { PausedBadge } from "../../../gallery/paused-badge";
import { RunRow } from "../../../runs/run-parts";
import { useLibrary } from "../../../state/library-context";
import { checkOnPhone, signInFor, stopCheckOnPhone, updateOnPhone, usePhone } from "../../../state/phone";
import type { UpdateAnswer } from "../../../state/phone";
import { useUpdates } from "../../../state/use-updates";
import { useUpdatesHere } from "../../../state/use-updates-here";
import { changeOrQueue } from "../../../state/use-change";
import { useAct, usePc } from "../../../state/use-pc";
import { phoneChecksAvailable } from "../../../../modules/phone-downloads";
import { NOTICE_SPACE, ProblemNotice } from "../../../ui/bars";
import { Notice, PrimaryButton, SecondaryButton, TextButton } from "../../../ui/controls";
import { openScreen } from "../../../ui/go";
import { Disclosure, Group, Row } from "../../../ui/group";
import { Header, LargeTitle } from "../../../ui/header";
import { Screen, useTopSpace } from "../../../ui/screen";
import { useTabScroll, useTabSpace } from "../../../ui/tab-space";
import { space, type, useColors } from "../../../ui/theme";
import { Text } from "../../../ui/text";
import { Loading } from "../../../ui/loading";
import { ProgressRail } from "../../../ui/progress-rail";

const OLD_PC = "Your PC's grabberX can't check for new posts from a phone yet. Update it on the PC to check from here.";

export default function UpdatesScreen() {
  const colors = useColors();
  const top = useTopSpace();
  const tabSpace = useTabSpace();
  const onScroll = useTabScroll();
  const pc = useAct();
  const { access, prefs } = useLibrary();
  const { updates, check, checkedBy, isKnown, paused, overview, reloadRuns } = useUpdates();
  const downloads = usePc("downloads", fetchDownloads, (data) => (data && recentRuns(data.runs).active ? ACTIVE_POLL_MS : IDLE_POLL_MS));
  const { state: phone, check: phoneCheck } = usePhone();
  const active = mergeRuns(runsGoingOn(downloads.data?.runs, pc.away), phone ? phoneRuns(phone) : [], phone?.jobs ?? []).filter((run) => isActiveStatus(run.status));

  const here = useUpdatesHere();
  const updateBlocked = here ? null : whyNot(pc.away, access, "canDownload");
  const checksHere = here && phoneChecksAvailable;
  const checkBlocked = checksHere ? null : whyNot(pc.away, access, "canDownload");
  // What this phone listed isn't what the PC would ask about again.
  const asksAgainHere = checksHere || checkedBy === "phone";
  const againBlocked = asksAgainHere ? null : checkBlocked;
  // The PC's check goes on without this phone, but only the PC can end it.
  const stopBlocked = checkedBy === "phone" ? null : whyNot(pc.away, access, "canDownload");
  const resumeBlocked = whyNotQueued(pc.away, access, prefs.mayDo, "canChangeSettings");
  const busy = pc.busy !== null;
  const checking = check?.status === "checking";
  // A PC that answered without a check is older than this phone.
  const oldPc = !checksHere && updates.data !== undefined && updates.data.check === null && !pc.away;
  const now = downloads.at || Date.now();

  const back = () => (router.canGoBack() ? router.back() : router.replace("/"));
  const after = () => {
    void reloadRuns();
    void downloads.reload();
    void updates.reload();
  };

  async function startCheck() {
    if (checkBlocked) return pc.say(checkBlocked, true);
    await pc.perform<unknown>("check", (session) => (checksHere ? checkOnPhone() : act(session, { action: "updates.check" })));
    void updates.reload();
  }

  async function checkAgain() {
    if (againBlocked) return pc.say(againBlocked, true);
    const results = check && check.status !== "idle" ? check.results : [];
    await pc.perform<unknown>("check", (session) => (asksAgainHere ? checkOnPhone(results) : act(session, { action: "updates.recheck" })));
    void updates.reload();
  }

  async function stopCheck() {
    if (stopBlocked) return pc.say(stopBlocked, true);
    await pc.perform<unknown>("check", (session) => (checkedBy === "phone" ? stopCheckOnPhone() : act(session, { action: "updates.stopCheck" })));
    void updates.reload();
  }

  async function signIn(folder: string) {
    await pc.perform("signIn", () => signInFor(folder), (done) => (done ? "Signed in. Check again to look at these accounts." : null));
  }

  async function update(folders: string[] | undefined) {
    if (updateBlocked) return pc.say(updateBlocked, true);
    await pc.perform<UpdateAnswer>(
      "update",
      (session) =>
        here ? updateOnPhone(folders) : act(session, folders ? { action: "accounts.update", accounts: folders } : { action: "accounts.update" }),
      (result) => (here ? updatedHereMessage : updatedAllMessage)(result.started, result.skipped),
    );
    after();
  }

  async function resume(folder: string) {
    if (resumeBlocked) return pc.say(resumeBlocked, true);
    await changeOrQueue(pc, {
      name: "pause",
      now: (session) => act(session, { action: "account.pause", account: folder, paused: false }),
      later: { action: "account.pause", account: folder, paused: false },
      done: () => `Automatic updates include ${folder} again.`,
      queued: `Resumed ${folder}.`,
    });
    void updates.reload();
  }

  const open = (folder: string) => openScreen({ pathname: "/account/[name]", params: { name: folder } });
  const waiting = overview?.waiting ?? [];
  const newFor = new Map((overview?.pausedWithNew ?? []).map((result) => [result.folder.toLowerCase(), result]));
  const pausedList = [...paused].sort((a, b) => a.localeCompare(b));
  const unknown = overview?.unknown ?? [];

  const parts = [
    active.length > 0 ? `${formatCount(active.length)} updating` : null,
    waiting.length > 0 ? `${formatCount(waiting.length)} with new posts` : null,
    pausedList.length > 0 ? `${formatCount(pausedList.length)} paused` : null,
  ].filter(Boolean);
  const subtitle = parts.length > 0 ? parts.join(", ") : isKnown ? "Nothing waiting" : null;

  const checkHint = oldPc
    ? OLD_PC
    : check && check.status !== "idle"
      ? checking && checkedBy === "phone" && phoneCheck?.hold
        ? `Checked ${check.checked} of ${check.total}. ${phoneCheck.hold}.`.replace("..", ".")
        : checking && stopBlocked
          ? `${stopBlocked} It was checking for new posts when it last answered.`
          : checkSummary(check, now)
      : (checkBlocked ?? "Looks for new posts without downloading anything.");
  const fraction = check && check.status !== "idle" && check.total > 0 ? Math.min(1, check.checked / check.total) : null;

  return (
    <Screen header={<Header back={{ label: "Library", onPress: back }} />} floating={<ProblemNotice message={pc.message} />}>
      <ScrollView
        contentContainerStyle={[styles.page, { paddingTop: top, paddingBottom: tabSpace + NOTICE_SPACE }]}
        onScroll={onScroll}
        scrollEventThrottle={16}
      >
        <LargeTitle title="Updates" subtitle={subtitle} inset={false} />

        <View style={styles.check}>
          <View style={styles.checkTop}>
            <View style={styles.fill}>
              <Text style={[type.label, { color: colors.ink }]}>Check for updates</Text>
              <Text accessibilityLiveRegion="polite" style={[type.small, { color: colors.ink2 }]}>
                {checkHint}
              </Text>
            </View>
            {oldPc ? null : checking ? (
              <SecondaryButton label="Stop" accessibilityLabel="Stop checking" busy={pc.busy === "check"} disabled={busy || stopBlocked !== null} onPress={() => void stopCheck()} />
            ) : (
              <PrimaryButton label="Check" accessibilityLabel="Check for updates" busy={pc.busy === "check"} disabled={busy || checkBlocked !== null} onPress={() => void startCheck()} />
            )}
          </View>
          {checking && fraction !== null ? (
            <ProgressRail label="Accounts checked" fraction={fraction} />
          ) : null}
        </View>

        {active.length > 0 ? (
          <View style={styles.section}>
            <Text accessibilityRole="header" style={[type.label, styles.heading, { color: colors.ink }]}>
              Updating now
            </Text>
            <View>
              {active.map((run, index) => (
                <RunRow
                  key={run.id}
                  run={run}
                  now={now}
                  first={index === 0}
                  last={index === active.length - 1}
                  onPress={() => openScreen({ pathname: "/history/[id]", params: { id: run.id } })}
                />
              ))}
            </View>
          </View>
        ) : null}

        {waiting.length > 0 ? (
          <Group title="New posts found" status={{ text: counted(waiting.length, "account") }}>
            {[
              ...waiting.map((result) => (
                <Row key={result.folder} label={result.folder} hint={newFilesLabel(result)}>
                  <TextButton label="Open" accessibilityLabel={`Open ${result.folder}`} onPress={() => open(result.folder)} />
                  <TextButton label="Update" accessibilityLabel={`Update ${result.folder}`} disabled={busy} onPress={() => void update([result.folder])} />
                </Row>
              )),
              <Row key="all" label={`${counted(waiting.length, "account")} with new posts`} hint="Downloads only the accounts listed here.">
                <PrimaryButton
                  label="Update all"
                  accessibilityLabel={`Update the ${counted(waiting.length, "account")} with new posts`}
                  busy={pc.busy === "update"}
                  disabled={busy}
                  onPress={() => void update(waiting.map((result) => result.folder))}
                />
              </Row>,
            ]}
          </Group>
        ) : null}

        {pausedList.length > 0 ? (
          <Group title="Paused" footer={`Automatic updates and Update all skip these until you resume them.${resumeBlocked ? ` ${resumeBlocked}` : ""}`}>
            {pausedList.map((folder) => {
              const found = newFor.get(folder.toLowerCase());
              return (
                <Row key={folder} label={folder} hint={found ? newFilesLabel(found) : null}>
                  <PausedBadge />
                  <TextButton label="Resume" accessibilityLabel={`Resume updates for ${folder}`} disabled={busy || resumeBlocked !== null} onPress={() => void resume(folder)} />
                </Row>
              );
            })}
          </Group>
        ) : null}

        {unknown.length > 0 ? (
          <Group>
            <Disclosure label="Not checked" summary={formatCount(unknown.length)}>
              {unknownGroups(unknown).flatMap((group) =>
                group.results.map((result) => (
                  <Row key={result.folder} label={result.folder} hint={group.kind === "other" ? result.reason : group.title}>
                    {group.kind === "noSite" ? (
                      <TextButton
                        label="Set account"
                        accessibilityLabel={`Set account of ${result.folder}`}
                        disabled={busy}
                        onPress={() => {
                          const why = whyNotSet(pc.away, access, prefs.mayDo);
                          if (why) pc.say(why, true);
                          else askSetAccount({ folder: result.folder, say: pc.say, onSet: () => void updates.reload() });
                        }}
                      />
                    ) : group.kind === "auth" && checkedBy === "phone" ? (
                      <TextButton label="Sign in" accessibilityLabel={`Sign in to check ${result.folder}`} disabled={busy || checking} onPress={() => void signIn(result.folder)} />
                    ) : null}
                  </Row>
                )),
              )}
              {/* A PC from before the reasons had kinds can't check only some accounts. */}
              {unknown.some((result) => result.kind !== undefined) ? (
                <Row label="Only these accounts" hint={againBlocked}>
                  <SecondaryButton label="Check again" accessibilityLabel="Check these accounts again" busy={pc.busy === "check"} disabled={busy || checking || againBlocked !== null} onPress={() => void checkAgain()} />
                </Row>
              ) : null}
            </Disclosure>
          </Group>
        ) : null}

        <Group footer={here ? `${whyHere(prefs.updateWith)} Paused accounts are skipped.` : "Paused accounts are skipped."}>
          <Row label="Update every account" hint={updateBlocked}>
            <SecondaryButton label="Update" accessibilityLabel="Update every account" busy={pc.busy === "update"} disabled={busy || updateBlocked !== null} onPress={() => void update(undefined)} />
          </Row>
        </Group>

        {updates.data === undefined && !updates.error && !(here && isKnown) ? <Loading /> : null}
        {updates.error && !updates.data && !(here && isKnown) ? <Notice text={updates.error} action="Try again" onAction={() => void updates.reload()} /> : null}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: space.screen, gap: space.section },
  fill: { flex: 1, gap: 2 },
  check: { gap: space.medium },
  checkTop: { flexDirection: "row", alignItems: "center", gap: space.medium },
  section: { gap: space.tight },
  heading: { paddingHorizontal: space.tight },
});
