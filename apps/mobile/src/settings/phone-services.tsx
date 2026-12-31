import { useState } from "react";
import { Linking, PermissionsAndroid, Platform } from "react-native";
import { addWidget, lockStatus, readChoices, servicesAvailable, setChoice } from "../../modules/phone-services";
import type { ServiceChoices } from "../../modules/phone-services";
import { confirmOwner, setLock, setLockAfter } from "../state/app-lock";
import { useLibrary } from "../state/library-context";
import { widgetChoiceChanged } from "../state/phone-services";
import { Notice, TextButton } from "../ui/controls";
import { Group, Row, SelectRow, SwitchRow } from "../ui/group";

const NOTIFY_OPTIONS: { value: ServiceChoices["notify"]; label: string; hint?: string }[] = [
  { value: "off", label: "Off" },
  { value: "failed", label: "When one fails", hint: "Failed or cut off downloads and scheduled updates, and files that couldn't be downloaded." },
  { value: "all", label: "When one ends", hint: "Also finished downloads, and scheduled updates that found something new." },
];

const LOCK_AFTER_OPTIONS = [
  { value: "0", label: "Right away" },
  { value: "60", label: "After 1 minute" },
  { value: "300", label: "After 5 minutes" },
  { value: "1800", label: "After 30 minutes" },
];

const WIDGET_MODES: { value: ServiceChoices["widgetMode"]; label: string }[] = [
  { value: "random", label: "A random photo" },
  { value: "latest", label: "Latest downloads" },
];

/** Android 13 and later ask before an app may post notifications; older phones allow it from install. */
async function mayNotify(): Promise<boolean> {
  if (Platform.OS !== "android" || Platform.Version < 33) return true;
  const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
  return result === PermissionsAndroid.RESULTS.GRANTED;
}

/** Notifications, the app lock and the home screen widget: the parts that work with the app closed. */
export function PhoneServicesSettings() {
  const { listing } = useLibrary();
  const [choices, setChoices] = useState(readChoices);
  const [note, setNote] = useState<{ text: string; settings?: boolean } | null>(null);
  if (!servicesAvailable) return null;

  const change = <K extends keyof ServiceChoices>(key: K, value: ServiceChoices[K]) => {
    setChoice(key, value);
    setChoices((now) => ({ ...now, [key]: value }));
  };

  const changeNotify = async <K extends "notify" | "notifyNew">(key: K, value: ServiceChoices[K]) => {
    setNote(null);
    if (value !== "off" && !(await mayNotify())) {
      setNote({ text: "Android isn't letting grabberX post notifications. You can allow them in the app's settings.", settings: true });
      return;
    }
    change(key, value);
  };

  const changeLock = async (on: boolean) => {
    setNote(null);
    if (lockStatus() !== "ready") {
      setNote({ text: "Set a screen lock (PIN, pattern, password or fingerprint) in Android's settings first." });
      return;
    }
    // The owner says yes both ways, so someone handed the open phone can't turn the lock off.
    const result = await confirmOwner(on ? "Turn on the app lock" : "Turn off the app lock");
    if (result !== "ok") {
      if (result !== "cancelled") setNote({ text: `Android couldn't check it's you: ${result.replace(/^error:/, "")}` });
      return;
    }
    setLock(on);
    setChoices((now) => ({ ...now, lock: on ? "on" : "off" }));
  };

  const changeWidget = <K extends "widgetMode" | "widgetAccount">(key: K, value: ServiceChoices[K]) => {
    change(key, value);
    widgetChoiceChanged();
  };

  const placeWidget = () => {
    setNote(null);
    if (!addWidget()) setNote({ text: "Your launcher can't add it from here. Touch and hold your home screen, then pick Widgets and find grabberX." });
  };

  const accounts = (listing?.accounts ?? []).map((account) => account.folder).sort((a, b) => a.localeCompare(b));
  const accountOptions = [{ value: "", label: "Every account" }, ...accounts.map((folder) => ({ value: folder, label: folder }))];
  const account = accounts.includes(choices.widgetAccount) ? choices.widgetAccount : "";

  return (
    <>
      <Group
        title="Notifications"
        footer="The phone asks the PC about every 15 minutes, and about every minute while a download runs. Android may wait longer while the phone sleeps, and what happens on the PC comes only while the phone can reach it."
      >
        <SelectRow label="Tell me about downloads" value={choices.notify} options={NOTIFY_OPTIONS} onChange={(value) => void changeNotify("notify", value)} />
        <SwitchRow
          label="Tell me about new posts"
          hint="After Check for updates on the PC, with Update all in the notification. With your PC away, this phone looks itself when the PC's schedule would, or once a day."
          value={choices.notifyNew === "on"}
          onChange={(on) => void changeNotify("notifyNew", on ? "on" : "off")}
        />
      </Group>
      <Group title="App lock" footer="Asks for your fingerprint, face or the phone's screen lock when grabberX opens.">
        <SwitchRow label="Lock grabberX" value={choices.lock === "on"} onChange={(on) => void changeLock(on)} />
        {choices.lock === "on" ? (
          <SelectRow
            label="Lock again"
            value={LOCK_AFTER_OPTIONS.some((option) => option.value === choices.lockAfter) ? choices.lockAfter : "0"}
            options={LOCK_AFTER_OPTIONS}
            onChange={(value) => {
              setLockAfter(value);
              setChoices((now) => ({ ...now, lockAfter: value }));
            }}
          />
        ) : null}
      </Group>
      <Group title="Home screen widget" footer="Pictures saved on this phone show anywhere; the rest only while the phone can reach the PC or Google Drive.">
        <SelectRow label="Shows" value={choices.widgetMode} options={WIDGET_MODES} onChange={(value) => changeWidget("widgetMode", value)} />
        <SelectRow label="From" value={account} options={accountOptions} onChange={(value) => changeWidget("widgetAccount", value)} />
        <Row label="Add to home screen">
          <TextButton label="Add" accessibilityLabel="Add the widget to the home screen" onPress={placeWidget} />
        </Row>
      </Group>
      {note ? (
        <Notice text={note.text} action={note.settings ? "Open settings" : undefined} onAction={note.settings ? () => void Linking.openSettings() : undefined} />
      ) : null}
    </>
  );
}
