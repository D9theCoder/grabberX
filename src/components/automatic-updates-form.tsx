"use client";

import { useEffect, useState, useTransition } from "react";
import { saveScheduleAction } from "@/app/actions";
import { CheckIcon } from "@/components/icons";
import { Group, InputRow, Row } from "@/components/ui/group";
import { Notice } from "@/components/ui/notice";
import { Segmented } from "@/components/ui/segmented";
import { Switch } from "@/components/ui/switch";
import { DEFAULT_SCHEDULE } from "@/lib/schedule";
import type { ScheduleFrequency, ScheduleSettings } from "@/lib/schedule";
import type { Settings } from "@/lib/spec";

const DEFAULT_TIME = DEFAULT_SCHEDULE.frequency.kind === "daily" ? DEFAULT_SCHEDULE.frequency.time : "03:00";
const DEFAULT_HOURS = 6;

function Saved() {
  return (
    <span className="inline-flex items-center gap-1 text-ink-2">
      <CheckIcon className="size-3" strokeWidth={2.25} />
      Saved
    </span>
  );
}

/** The "Automatic updates" group on the Settings page. */
export function AutomaticUpdatesForm({ initial }: { initial: Settings }) {
  const [schedule, setSchedule] = useState<ScheduleSettings>(initial.schedule);
  const [kind, setKind] = useState<ScheduleFrequency["kind"]>(initial.schedule.frequency.kind);
  const [draft, setDraft] = useState({
    time: initial.schedule.frequency.kind === "daily" ? initial.schedule.frequency.time : DEFAULT_TIME,
    hours:
      initial.schedule.frequency.kind === "everyHours"
        ? String(initial.schedule.frequency.hours)
        : String(DEFAULT_HOURS),
  });
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();

  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), 1500);
    return () => clearTimeout(timer);
  }, [saved]);

  const savedTime = schedule.frequency.kind === "daily" ? schedule.frequency.time : DEFAULT_TIME;
  const savedHours =
    schedule.frequency.kind === "everyHours" ? schedule.frequency.hours : DEFAULT_HOURS;

  function save(changes: Partial<{ enabled: boolean; kind: ScheduleFrequency["kind"]; time: string; hours: string }>) {
    const frequency: ScheduleFrequency =
      (changes.kind ?? kind) === "daily"
        ? { kind: "daily", time: changes.time ?? draft.time }
        : { kind: "everyHours", hours: Number(changes.hours ?? draft.hours) };
    const enabled = changes.enabled ?? schedule.enabled;
    setError(null);

    startSaving(async () => {
      const result = await saveScheduleAction({ enabled, frequency });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const next = result.data.schedule;
      setSchedule(next);
      setKind(next.frequency.kind);
      if (next.frequency.kind === "everyHours") {
        const { hours } = next.frequency;
        setDraft((current) => ({ ...current, hours: String(hours) }));
      }
      setSaved(true);
    });
  }

  return (
    <div className="flex flex-col gap-2">
      <Group
        title="Automatic updates"
        foot="Pause an account in the Library to leave it out. Each pass only downloads what is new, and a run that needs you to sign in shows up in History."
      >
        <Switch
          className="min-h-11.5 px-3.5 py-2"
          label="Update on a schedule"
          checked={schedule.enabled}
          disabled={saving}
          onChange={(enabled) => save({ enabled })}
          hint={
            saving && !saved ? "Saving…" : saved ? <Saved /> : "grabberX must be running (in the tray) for updates to happen."
          }
        />
        <Row label="Frequency">
          <Segmented
            label="Frequency"
            size="sm"
            value={kind}
            onChange={(value) => save({ kind: value as ScheduleFrequency["kind"] })}
            options={[
              { value: "daily", label: "Every day" },
              { value: "everyHours", label: "Every N hours" },
            ]}
          />
        </Row>
        {kind === "daily" ? (
          <InputRow
            label="Time"
            type="time"
            value={draft.time}
            disabled={saving}
            hint={saved ? <Saved /> : "On this PC's clock."}
            onChange={(event) => setDraft((current) => ({ ...current, time: event.target.value }))}
            onBlur={() => draft.time !== savedTime && save({ time: draft.time })}
          />
        ) : (
          <InputRow
            label="Hours between updates"
            type="number"
            min={1}
            max={168}
            value={draft.hours}
            disabled={saving}
            hint={saved ? <Saved /> : "1 to 168 hours, counted from the last pass."}
            onChange={(event) => setDraft((current) => ({ ...current, hours: event.target.value }))}
            onBlur={() => Number(draft.hours) !== savedHours && save({ hours: draft.hours })}
          />
        )}
      </Group>
      {error ? <Notice tone="danger">{error}</Notice> : null}
    </div>
  );
}
