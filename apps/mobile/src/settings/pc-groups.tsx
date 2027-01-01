/** The PC's own settings as groups for the phone's Settings: beside this phone's where it may change them, else all on one page to look at. */
import { use, useState } from "react";
import type { ReactNode } from "react";
import { STORY_UPDATES } from "@grabberx/shared/lib/spec";
import { STORY_UPDATE_HINTS, STORY_UPDATE_INFO, STORY_UPDATE_LABELS } from "@grabberx/shared/lib/stories";
import { MEDIA_OPTIONS } from "@grabberx/shared/lib/update-take";
import { cookiesPatch, frequencyOfKind } from "../core/settings";
import { BROWSERS } from "../download/options";
import { Notice } from "../ui/controls";
import { DriveGroup } from "../ui/drive-group";
import { CommitRow, Disclosure, Group, Row, Segmented, SelectRow, SwitchRow } from "../ui/group";
import { Text } from "../ui/text";
import { type, useColors } from "../ui/theme";
import { CaptionFillRow } from "./captions";
import type { PcSettingsForm } from "./pc-settings";
import { ChooseTab } from "./choose-tab";

/** Says whose answer it is while the PC can't be asked, and stands in for settings not read yet. */
export function PcPart({ form, children }: { form: PcSettingsForm; children: ReactNode }) {
  const colors = useColors();
  if (!form.shown) return form.unread;
  return (
    <>
      {form.away ? <Text style={[type.small, { color: colors.ink2 }]}>Your PC can&apos;t be reached. It gets what you change here when it&apos;s back.</Text> : null}
      {children}
    </>
  );
}

export function PcSignIn({ form, title = "On the PC" }: { form: PcSettingsForm; title?: string }) {
  const settings = form.shown?.settings;
  if (!settings) return null;
  const { browser, profile = "" } = settings.cookies;
  return (
    <Group title={title} status={form.statusOf("signin")}>
      <SelectRow label="Cookies from" value={browser} options={BROWSERS} disabled={form.locked} onChange={(next) => form.save("signin", { settings: cookiesPatch(next, profile) })} />
      <CommitRow
        wide
        label="Browser profile"
        info="Leave it empty for the browser's default profile."
        placeholder="Default"
        value={profile}
        disabled={form.locked}
        onCommit={(next) => form.save("signin", { settings: cookiesPatch(browser, next) })}
      />
    </Group>
  );
}

export function PcDownloads({ form, title = "On the PC" }: { form: PcSettingsForm; title?: string }) {
  const settings = form.shown?.settings;
  const { locked, save, saveNumber, away } = form;
  if (!settings) return null;
  const { schedule } = settings;
  const { frequency } = schedule;
  return (
    <Group title={title} status={form.statusIn(["downloads", "schedule", "captions", "stories"])}>
      <Row label="Media">
        <Segmented label="Media" value={settings.defaultMedia} options={MEDIA_OPTIONS.map((option) => ({ ...option, disabled: locked }))} onChange={(defaultMedia) => save("downloads", { settings: { defaultMedia } })} />
      </Row>
      <Row label="Runs at the same time">
        <Segmented
          label="Runs at the same time"
          value={String(settings.concurrency)}
          options={["1", "2", "3"].map((value) => ({ value, label: value, disabled: locked }))}
          onChange={(value) => save("downloads", { settings: { concurrency: Number(value) } })}
        />
      </Row>
      <SwitchRow
        label="Update on a schedule"
        info="Looks for new files of every account that isn't paused, while grabberX runs on the PC. To pause one, open it and choose Pause automatic updates in its menu."
        value={schedule.enabled}
        disabled={locked}
        onChange={(enabled) => save("schedule", { settings: { schedule: { ...schedule, enabled } } })}
      />
      {schedule.enabled ? (
        <SelectRow
          label="How often"
          value={frequency.kind}
          options={[
            { value: "daily", label: "Every day" },
            { value: "everyHours", label: "Every few hours" },
          ]}
          disabled={locked}
          onChange={(kind) => save("schedule", { settings: { schedule: { enabled: true, frequency: frequencyOfKind(kind) } } })}
        />
      ) : null}
      {schedule.enabled && frequency.kind === "daily" ? (
        <CommitRow
          label="Time"
          hint="24-hour, like 03:00."
          keyboard="numbers-and-punctuation"
          value={frequency.time}
          disabled={locked}
          onCommit={(time) => save("schedule", { settings: { schedule: { enabled: true, frequency: { kind: "daily", time: time.trim() } } } })}
        />
      ) : null}
      {schedule.enabled && frequency.kind === "everyHours" ? (
        <CommitRow
          label="Hours between updates"
          hint="1 to 168."
          keyboard="number-pad"
          value={String(frequency.hours)}
          disabled={locked}
          onCommit={(raw) => saveNumber("schedule", raw, (hours) => ({ settings: { schedule: { enabled: true, frequency: { kind: "everyHours", hours } } } }))}
        />
      ) : null}
      {settings.storyUpdates === undefined ? null : (
        <SelectRow
          label="Stories in updates"
          hint={STORY_UPDATE_HINTS[settings.storyUpdates]}
          info={STORY_UPDATE_INFO}
          value={settings.storyUpdates}
          options={STORY_UPDATES.map((value) => ({ value, label: STORY_UPDATE_LABELS[value] }))}
          disabled={locked}
          onChange={(storyUpdates) => save("stories", { settings: { storyUpdates } })}
        />
      )}
      {settings.saveCaptions === undefined ? null : (
        <SwitchRow
          label="Save captions"
          hint="Search finds posts by their words."
          value={settings.saveCaptions}
          disabled={locked}
          onChange={(saveCaptions) => save("captions", { settings: { saveCaptions } })}
        />
      )}
      {settings.saveCaptions === undefined || away ? null : <CaptionFillRow />}
      <Disclosure label="More options">
        <CommitRow
          label="Runs kept in History"
          info="Older run records and logs are deleted. Downloaded files stay."
          keyboard="number-pad"
          value={String(settings.historyRetention)}
          disabled={locked}
          onCommit={(raw) => saveNumber("downloads", raw, (historyRetention) => ({ settings: { historyRetention } }))}
        />
        {settings.removeEmptyAccounts === undefined ? null : (
          <SwitchRow
            label="Remove empty accounts"
            info="Deleting an account's last file moves its folder to the PC's Recycle Bin too."
            value={settings.removeEmptyAccounts}
            disabled={locked}
            onChange={(removeEmptyAccounts) => save("downloads", { settings: { removeEmptyAccounts } })}
          />
        )}
      </Disclosure>
    </Group>
  );
}

export function PcDrive({ form, title = "On the PC" }: { form: PcSettingsForm; title?: string }) {
  const drive = form.shown?.drive;
  const choose = use(ChooseTab);
  // Kept while the PC is away: what it was doing then says nothing of now.
  const [quiet] = useState({ sync: undefined, headline: "Google Drive sync continues when your PC runs.", detail: null });
  if (!drive) return <Notice text="Update grabberX on the PC to set up Google Drive from here." />;
  return (
    <DriveGroup
      title={title}
      drive={form.away ? { ...drive, ...quiet } : drive}
      locked={form.locked}
      status={form.statusOf("drive")}
      onSave={(patch) => form.save("drive", { drive: patch })}
      onSync={() => form.save("drive", { driveAction: "drive.sync" }, "Sync started")}
      onStorage={() => choose("storage")}
    />
  );
}
