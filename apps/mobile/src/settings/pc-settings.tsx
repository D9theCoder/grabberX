/** The PC's settings on a screen of the phone's: reading them, changing them in order, and what stands there without them. */
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ActivityIndicator } from "react-native";
import { PHONE_PERMISSION_LABEL } from "@grabberx/shared/lib/mobile-actions";
import { act, fetchSettings } from "../core/api";
import type { PcSettings, Session } from "../core/api";
import { IDLE_POLL_MS } from "../core/runs";
import { applyChange, changeAction, wholeNumber } from "../core/settings";
import type { SettingsChange } from "../core/settings";
import { useLibrary, useMedia } from "../state/library-context";
import { usePc } from "../state/use-pc";
import { Notice } from "../ui/controls";
import { type, useColors } from "../ui/theme";
import { Text } from "../ui/text";

export type Section = "signin" | "downloads" | "schedule" | "captions" | "stories" | "drive";
type Status = { section: Section; text: string; danger?: boolean };

export interface PcSettingsForm {
  shown: PcSettings | undefined;
  locked: boolean;
  save: (section: Section, change: SettingsChange, done?: string) => void;
  saveNumber: (section: Section, raw: string, change: (value: number) => SettingsChange) => void;
  statusOf: (section: Section) => Status | null;
  reload: () => Promise<void>;
  /** The PC can't be reached: nothing of its settings is shown then, rather than old values or a wait for them. */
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
  const { session, access } = useLibrary();
  // Also from the start of the app, where the PC didn't answer the last time and hasn't yet.
  const { away } = useMedia();
  const colors = useColors();
  const pc = usePc("settings", fetchSettings, (data) => (data?.drive?.enabled ? DRIVE_POLL_MS : data ? null : IDLE_POLL_MS));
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
  const shown = pending ?? pc.data ?? (session ? remembered.get(session) : undefined);
  // A remembered answer may be out of date, so nothing is changed from it.
  const locked = !access.canChangeSettings || away || (!pending && !pc.data);

  /** One at a time and in order, so a quick second change can't be overtaken by the first. */
  function save(section: Section, change: SettingsChange, done = "Saved") {
    // A field that was open when the PC went keeps what was typed, to be saved once it is back.
    if (!session || !shown || away) return;
    setPending(applyChange(shown, change));
    setStatus(null);
    waiting.current += 1;
    queue.current = queue.current.then(async () => {
      try {
        await act(session, changeAction(change));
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
    away,
    save,
    saveNumber,
    statusOf: (section) => (status?.section === section ? status : null),
    reload: pc.reload,
    unread: away ? null : pc.error ? <Notice text={pc.error} action="Try again" onAction={() => void pc.reload()} /> : <ActivityIndicator color={colors.accent} />,
    viewOnly: access.canChangeSettings || away ? null : (
      <Text style={[type.small, { color: colors.ink2 }]}>
        This phone can only view the PC&apos;s settings. To change them, turn on &quot;{PHONE_PERMISSION_LABEL.canChangeSettings}&quot; for it on the PC in
        Settings → Phones.
      </Text>
    ),
  };
}
