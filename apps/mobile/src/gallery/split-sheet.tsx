import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";
import { mixedSiteNames, splitGroupDetail, splitSummaryMessage, splitTargetProblem } from "@grabberx/shared/lib/site-split";
import type { SplitPlan } from "@grabberx/shared/lib/site-split";
import { siteDef } from "@grabberx/shared/lib/sites";
import type { SiteId } from "@grabberx/shared/lib/spec";
import { act, fetchSplitPlan } from "../core/api";
import { useLibrary } from "../state/library-context";
import { hasUnsent } from "../state/phone";
import { queueChange } from "../state/pc-queue";
import { useChange } from "../state/use-change";
import type { useAct } from "../state/use-pc";
import { PrimaryButton, TextButton } from "../ui/controls";
import { FieldRow, Group, Row } from "../ui/group";
import { SplitIcon } from "../ui/menu-icons";
import { confirm, Sheet, SheetRow } from "../ui/overlays";
import { Text } from "../ui/text";
import { space, type, useColors } from "../ui/theme";

/** In an account's menu, while its folder holds the files of more than one site. Away from the PC it waits for it. */
export function SplitRow({ sites, busy, onPress }: { sites: readonly SiteId[] | undefined; busy: boolean; onPress: () => void }) {
  const { whyNotChange } = useChange();
  if (!sites || sites.length < 2) return null;
  const why = whyNotChange("canManageFiles");
  return <SheetRow label="Split folder…" icon={SplitIcon} disabled={busy || why !== null} hint={why ?? `It mixes ${mixedSiteNames(sites)}.`} onPress={onPress} />;
}

/** Splitting a folder by site, as the PC's own dialog does it. `ask` opens the sheet for a folder. */
export function useSplitFolder(pc: ReturnType<typeof useAct>, onSplit: () => void) {
  const { albumSplit } = useLibrary();
  // What the sheet shows stays while it closes.
  const [asked, setAsked] = useState<{ folder: string; open: boolean } | null>(null);
  const close = () => setAsked((current) => current && { ...current, open: false });

  async function split(folder: string, targets: Partial<Record<SiteId, string>>) {
    const done = await pc.perform(
      "split",
      (session) => act(session, { action: "account.split", account: folder, targets }),
      (answer) => (answer.split ? splitSummaryMessage(answer.split) : null),
    );
    if (!done?.split) return;
    await albumSplit(folder, done.split.created.map((entry) => entry.folder));
    onSplit();
  }

  return {
    /** `sites`: what the folder mixes, by what the PC said last. */
    ask: (folder: string, sites: readonly SiteId[] | undefined) => {
      if (pc.away) {
        if (!sites) return;
        confirm({
          title: `Split ${folder}?`,
          body: `When your PC is back, each site gets its own folder there (${mixedSiteNames(sites)}), with its files, favorites and history. Nothing is deleted. The new folders are named by the PC.`,
          action: "Split folder",
          onConfirm: () => {
            const undo = queueChange({ action: "account.split", account: folder, saw: [...sites] });
            pc.say(`${folder} is split when your PC is back.`, false, { label: "Undo", onPress: undo });
          },
        });
        return;
      }
      if (hasUnsent(folder)) pc.say(`Files of ${folder} are still on their way from this phone to your PC. Split it once they are there.`, true);
      else setAsked({ folder, open: true });
    },
    sheet: (
      <Sheet open={asked?.open ?? false} onClose={close}>
        {asked ? <Contents key={asked.folder} folder={asked.folder} onClose={close} onSplit={(targets) => void split(asked.folder, targets)} /> : null}
      </Sheet>
    ),
  };
}

function Contents({ folder, onClose, onSplit }: { folder: string; onClose: () => void; onSplit: (targets: Partial<Record<SiteId, string>>) => void }) {
  const { session } = useLibrary();
  const colors = useColors();
  const [plan, setPlan] = useState<SplitPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [targets, setTargets] = useState<Partial<Record<SiteId, string>>>({});

  useEffect(() => {
    if (!session) return;
    let alive = true;
    fetchSplitPlan(session, folder).then(
      (found) => {
        if (!alive) return;
        setPlan(found);
        setTargets(Object.fromEntries(found.groups.filter((group) => !group.keep).map((group) => [group.site, group.folder])));
      },
      (reason: unknown) => alive && setError(reason instanceof Error ? reason.message : "The folder couldn't be read."),
    );
    return () => {
      alive = false;
    };
  }, [session, folder]);

  const kept = plan?.groups.find((group) => group.keep);
  const moved = plan?.groups.filter((group) => !group.keep) ?? [];
  const problemOf = (site: SiteId) => splitTargetProblem(targets[site] ?? "", folder);
  const names = moved.map(({ site }) => (targets[site] ?? "").trim().toLowerCase());
  const ready = moved.length > 0 && moved.every(({ site }) => problemOf(site) === null) && new Set(names).size === names.length;

  return (
    <View style={styles.body}>
      <View style={styles.titleRow}>
        <Text accessibilityRole="header" style={[type.title, styles.title, { color: colors.ink }]}>
          Split {folder}
        </Text>
        <TextButton label="Cancel" onPress={onClose} />
      </View>
      <Text style={[type.body, { color: error ? colors.danger : colors.ink2 }]}>
        {error ?? (plan ? "Nothing is deleted. Each site gets its own folder on your PC, with its files, favorites and history." : "Checking files and download history…")}
      </Text>
      {plan ? (
        <Group>
          {kept ? <Row label={`${siteDef(kept.site).label} stays in ${kept.folder}`} hint={splitGroupDetail(kept)} /> : null}
          {moved.map((group) => (
            <FieldRow
              key={group.site}
              wide
              label={`Folder for ${siteDef(group.site).label}`}
              hint={splitGroupDetail(group)}
              value={targets[group.site] ?? ""}
              error={problemOf(group.site) ?? undefined}
              onChange={(value) => setTargets((current) => ({ ...current, [group.site]: value }))}
            />
          ))}
        </Group>
      ) : null}
      {plan && plan.unclassifiedFiles > 0 ? (
        <Text style={[type.small, { color: colors.ink2 }]}>
          {formatCount(plan.unclassifiedFiles)} {plan.unclassifiedFiles === 1 ? "file" : "files"} ({formatBytes(plan.unclassifiedBytes)}) can&apos;t be matched to a site, so{" "}
          {plan.unclassifiedFiles === 1 ? "it stays" : "they stay"} in {folder}.
        </Text>
      ) : null}
      {plan?.onDrive ? <Text style={[type.small, { color: colors.ink2 }]}>Nothing on Google Drive is deleted.</Text> : null}
      <PrimaryButton
        label="Split folder"
        disabled={!ready}
        onPress={() => {
          onSplit(Object.fromEntries(moved.map(({ site }) => [site, targets[site]!.trim()])));
          onClose();
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: space.screen, paddingTop: space.small, gap: space.medium },
  titleRow: { flexDirection: "row", alignItems: "center" },
  title: { flex: 1 },
});
