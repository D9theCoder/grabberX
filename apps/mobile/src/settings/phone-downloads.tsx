import { useState } from "react";
import { formatBytes } from "@grabberx/shared/lib/format";
import { PHONE_SIGN_IN, signInIsOptional } from "@grabberx/shared/lib/phone-downloads";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import { awayWorkAvailable, freeSyncedPhoneFiles, phoneDownloadsAvailable, setPhoneFilesOpen, signInOnPhone, signOutOnPhone, updatePhoneEngine } from "../../modules/phone-downloads";
import { AWAY_UPDATES } from "../core/away-schedule";
import { counted } from "../core/look";
import { syncLine } from "../core/phone-runs";
import { UPDATE_WITH, UPDATE_WITH_HINTS } from "../core/update-with";
import { scheduleKnown } from "../state/away-schedule";
import { useLibrary, useMedia } from "../state/library-context";
import { usePhone, wakePhone } from "../state/phone";
import { TextButton } from "../ui/controls";
import { Group, Row, Segmented, SelectRow, StackedRow, SwitchRow } from "../ui/group";
import { confirm } from "../ui/overlays";

type Where = "open" | "engine" | "free" | keyof typeof PHONE_SIGN_IN;

/** Downloads this phone does itself: its sign-ins, where files go, and what the PC has of them. */
export function PhoneDownloadsSettings() {
  const { away } = useMedia();
  const { prefs, setUpdateWith, setAwayUpdates } = useLibrary();
  const { state } = usePhone();
  const [busy, setBusy] = useState<Where | null>(null);
  const [failed, setFailed] = useState<{ where: Where; text: string } | null>(null);
  if (!phoneDownloadsAvailable || !state) return null;

  const schedule = scheduleKnown();
  const scheduled = schedule?.enabled === true;
  const working = state.jobs.some((job) => isActiveStatus(job.status));
  const line = syncLine(state, Date.now());
  const unsent = state.sync.waiting;

  const run = async (where: Where, job: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(where);
    setFailed(null);
    try {
      await job();
    } catch (error) {
      setFailed({ where, text: error instanceof Error ? error.message : "That didn't work. Try again." });
    } finally {
      setBusy(null);
    }
  };
  /** A row's own hint is where its failure is said. */
  const hinted = (where: Where, text: string) => (failed?.where === where ? { hint: failed.text, tone: "danger" as const } : { hint: text });

  return (
    <>
      <Group
        title="Updates"
        footer="Update accounts with is for updates you start on this phone. With your PC away, this phone can keep its schedule: Android picks the exact moment and gives it about 10 minutes at a time, so many accounts take a few rounds."
      >
        <StackedRow label="Update accounts with" hint={UPDATE_WITH_HINTS[prefs.updateWith]}>
          <Segmented label="Update accounts with" value={prefs.updateWith} options={UPDATE_WITH} onChange={setUpdateWith} stretch />
        </StackedRow>
        {awayWorkAvailable ? (
          <SelectRow
            label="Automatic updates while your PC is away"
            hint={scheduled ? undefined : schedule ? "Automatic updates are off on your PC. Turn them on in Settings → Downloads first." : "This phone learns the schedule from your PC the next time it is in reach."}
            value={prefs.awayUpdates}
            options={AWAY_UPDATES}
            disabled={!scheduled && prefs.awayUpdates === "off"}
            onChange={setAwayUpdates}
          />
        ) : null}
      </Group>
      <Group
        title="Sign in on this phone"
        footer="You sign in on the site's own page. grabberX keeps the session, encrypted, on this phone only and never sees your password."
      >
        {(Object.entries(PHONE_SIGN_IN) as [keyof typeof PHONE_SIGN_IN, string][]).map(([site, label]) => {
          const on = state.signedIn.includes(site);
          return (
            <Row key={site} label={label} {...hinted(site, on ? "Signed in" : signInIsOptional(site) ? "Not signed in. Only posts and stories that aren't open to everyone need it." : "Not signed in")}>
              <TextButton
                label={on ? "Sign out" : "Sign in"}
                accessibilityLabel={`${on ? "Sign out of" : "Sign in to"} ${label}`}
                disabled={busy !== null}
                onPress={() => void run(site, () => (on ? signOutOnPhone(site) : signInOnPhone(site)))}
              />
            </Row>
          );
        })}
      </Group>
      <Group
        title="Downloads on this phone"
        footer="This phone downloads at full quality and keeps what it gets, and your PC gets the files when it can be reached. Deleting here never deletes on the PC by itself."
      >
        <Row label="Sync with your PC" hint={line.text} tone={line.danger ? "danger" : undefined}>
          {away ? null : <TextButton label="Sync now" disabled={state.sync.running} onPress={() => wakePhone(true)} />}
        </Row>
        <Row
          label="Saved here"
          {...hinted("free", state.files === 0 ? "Nothing yet." : `${counted(state.files, "file")}, ${formatBytes(state.bytes)}. Your PC has ${formatBytes(state.syncedBytes)} of it.`)}
        >
          <TextButton
            label="Free up"
            accessibilityLabel="Delete this phone's copies of what the PC has"
            disabled={busy !== null || state.syncedBytes === 0}
            onPress={() =>
              confirm({
                title: `Free up ${formatBytes(state.syncedBytes)}?`,
                body: `Deletes this phone's own copies of files your PC has. They stay in the library and load from the PC.${unsent > 0 ? ` ${counted(unsent, "file")} not on the PC yet ${unsent === 1 ? "stays" : "stay"} here.` : ""}`,
                action: "Free up",
                onConfirm: () => void run("free", freeSyncedPhoneFiles),
              })
            }
          />
        </Row>
        {state.canOpen ? (
          <SwitchRow
            label="Show in the phone's gallery"
            {...hinted(
              "open",
              busy === "open"
                ? "Moving the files…"
                : working
                  ? "Wait until this phone's downloads are done."
                  : "Keeps them in Pictures/grabberX, where every app sees them. Off, only grabberX does.",
            )}
            value={state.open}
            disabled={busy !== null || working}
            onChange={(on) => void run("open", () => setPhoneFilesOpen(on))}
          />
        ) : null}
        <Row label="gallery-dl" {...hinted("engine", state.engine ? `Version ${state.engine}. It looks for a newer one every few days.` : "Fetched with your first download, about 1 MB.")}>
          <TextButton
            label={state.engine ? "Update" : "Get it"}
            accessibilityLabel={state.engine ? "Update gallery-dl" : "Get gallery-dl"}
            disabled={busy !== null || working}
            onPress={() => void run("engine", updatePhoneEngine)}
          />
        </Row>
      </Group>
    </>
  );
}
