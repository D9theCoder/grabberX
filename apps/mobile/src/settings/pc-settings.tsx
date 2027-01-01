/** The PC's settings on a screen of the phone's: reading them, changing them in order, and what stands there without them. */
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { PHONE_PERMISSION_LABEL } from "@grabberx/shared/lib/mobile-actions";
import { act, fetchSettings } from "../core/api";
import type { PcSettings, Session } from "../core/api";
import { IDLE_POLL_MS } from "../core/runs";
import { applyChange, changeAction, wholeNumber } from "../core/settings";
import type { SettingsChange } from "../core/settings";
import { useLibrary, useMedia } from "../state/library-context";
import { settingsChange, withQueuedSettings } from "../core/pc-queue";
import { queueChange, supersede, useQueue } from "../state/pc-queue";
import { TOLD_LATER } from "../state/use-change";
import { useKeptPc } from "../state/use-pc";
import { Notice } from "../ui/controls";
import { type, useColors } from "../ui/theme";
import { Text } from "../ui/text";
import { Loading } from "../ui/loading";

export type Section = "signin" | "downloads" | "schedule" | "captions" | "stories" | "drive";
type Status = { section: Section; text: string; danger?: boolean };

export interface PcSettingsForm {
  shown: PcSettings | undefined;
  locked: boolean;
  /** This phone was given the right to change them. */
  mayChange: boolean;
  save: (section: Section, change: SettingsChange, done?: string) => void;
  saveNumber: (section: Section, raw: string, change: (value: number) => SettingsChange) => void;
  statusOf: (section: Section) => Status | null;
  /** Of a group that holds several sections. */
  statusIn: (sections: readonly Section[]) => Status | null;
  reload: () => Promise<void>;
  /** The PC can't be reached: its settings are the ones it told last, and changes wait for it. */
  away: boolean;
  /** What stands where the PC's settings go until it has answered. */
  unread: ReactNode;
  /** Says that this phone may only look, when that is so. */
  viewOnly: ReactNode;
}

/** While Drive is on, what it says it is doing changes on its own. */
const DRIVE_POLL_MS = 5000;
const SAVED_MS = 5000;
const FAILED_MS = 10_000;

// What the PC last said, so the screen opens at its full size the next time and its answer pushes nothing down.
const remembered = new WeakMap<Session, PcSettings>();

export function usePcSettings(): PcSettingsForm {
  const { session, access, prefs } = useLibrary();
  const queued = useQueue();
  // Also from the start of the app, where the PC didn't answer the last time and hasn't yet.
  const { away } = useMedia();
  const colors = useColors();
  const pc = useKeptPc("settings", fetchSettings, (data) => (data?.drive?.enabled ? DRIVE_POLL_MS : data ? null : IDLE_POLL_MS));
  /** What the screen shows while changes are on their way. */
  const [pending, setPending] = useState<PcSettings | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const queue = useRef(Promise.resolve());
  const waiting = useRef(0);

  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(null), status.danger ? FAILED_MS : SAVED_MS);
    return () => clearTimeout(timer);
  }, [status]);

  if (session && pc.data) remembered.set(session, pc.data);
  const known = pc.data ?? (session ? remembered.get(session) : undefined);
  const shown = pending ?? (known && withQueuedSettings(known, queued));
  // A remembered answer may be out of date. A change of it says what it went by, and the PC compares.
  const mayChange = away ? prefs.mayDo === null || prefs.mayDo.includes("canChangeSettings") : access.canChangeSettings;
  const locked = !mayChange || (!pending && !known);

  /** One at a time and in order, so a quick second change can't be overtaken by the first. */
  function save(section: Section, change: SettingsChange, done = "Saved") {
    if (!session || !shown) return;
    if (away) {
      if ("driveAction" in change) return setStatus({ section, text: "Your PC does that by itself once it's back." });
      const later = settingsChange(shown, change);
      if (later) queueChange(later);
      return setStatus({ section, text: TOLD_LATER });
    }
    setPending(applyChange(shown, change));
    setStatus(null);
    waiting.current += 1;
    queue.current = queue.current.then(async () => {
      try {
        await act(session, changeAction(change));
        const keys = Object.keys("settings" in change ? change.settings : "drive" in change ? change.drive : {});
        supersede((old) => old.action === ("drive" in change ? "drive.save" : "settings.save") && Object.keys(old.patch).some((key) => keys.includes(key)));
        setStatus({ section, text: done });
      } catch (error) {
        setStatus({ section, text: error instanceof Error ? error.message : "That couldn't be saved.", danger: true });
      }
      await pc.reload();
      waiting.current -= 1;
      if (waiting.current === 0) setPending(null);
    });
  }

  function saveNumber(section: Section, raw: string, change: (value: number) => SettingsChange) {
    const value = wholeNumber(raw);
    if (value === null) setStatus({ section, text: "Use a whole number.", danger: true });
    else save(section, change(value));
  }

  return {
    shown,
    locked,
    mayChange,
    away,
    save,
    saveNumber,
    statusOf: (section) => (status?.section === section ? status : null),
    statusIn: (sections) => (status && sections.includes(status.section) ? status : null),
    reload: pc.reload,
    unread: away ? <Notice text="Your PC's settings show here once this phone has read them." /> : pc.error ? <Notice text={pc.error} action="Try again" onAction={() => void pc.reload()} /> : <Loading />,
    viewOnly: mayChange ? null : (
      <Text style={[type.small, { color: colors.ink2 }]}>
        This phone can only view the PC&apos;s settings. To change them, turn on &quot;{PHONE_PERMISSION_LABEL.canChangeSettings}&quot; for it on the PC in
        Settings → Phones.
      </Text>
    ),
  };
}
