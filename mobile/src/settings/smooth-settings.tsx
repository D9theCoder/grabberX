import { useState } from "react";
import {
  ALGORITHM_CHOICES,
  ALGORITHMS,
  DEFAULT_INTERPOLATION,
  effectiveValues,
  INTERPOLATION_PRESETS,
  INTERPOLATION_TARGETS,
  OPTION_FIELDS,
  OPTION_GROUPS,
  phoneHalfSearch,
  PRESET_LABELS,
  PRESET_VALUES,
  SIZE_LIMIT_LABELS,
  SIZE_LIMITS,
  TARGET_LABELS,
} from "@/lib/interpolation";
import type { InterpolationSettings, OptionField, OptionValue } from "@/lib/interpolation";
import { videoPlayers } from "../state/media-ready";
import { setSmooth, useSmooth } from "../state/smooth";
import type { Smooth } from "../state/storage";
import { useSettled } from "../ui/apple-stack";
import { TextButton } from "../ui/controls";
import { confirm } from "../ui/overlays";
import { CommitRow, Disclosure, Group, Row, Segmented, SelectRow, SheetFieldRow, SwitchRow } from "../ui/group";

// The phone has no NVIDIA card, so its optical flow is left to the PC.
const GROUPS = OPTION_GROUPS.filter((group) => group !== "NVIDIA Optical Flow");
const EXTRA_FIELDS = [
  { key: "super", label: "Frame preparation" },
  { key: "analyse", label: "Motion search" },
  { key: "smooth", label: "Rendering" },
] as const;

function choiceText(field: OptionField, value: OptionValue): string {
  if (field.kind === "toggle") return value ? "On" : "Off";
  return field.choices?.find((choice) => choice.value === value)?.label ?? String(value);
}

/** Smooth motion on this phone: the Motion tab of Settings, as the groups of its list. */
export function SmoothSettings() {
  const { on, pc, pcMethod, settings } = useSmooth();
  // The long list is built once the slide is over.
  const settled = useSettled();
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});

  function change(next: Partial<InterpolationSettings>) {
    setSmooth({ settings: { ...settings, ...next } });
    videoPlayers.drain();
  }

  function setOption(id: string, value: OptionValue | null) {
    const values = { ...settings.values };
    if (value === null) delete values[id];
    else values[id] = value;
    change({ values });
  }

  const fail = (id: string, text: string | undefined) => setErrors((current) => ({ ...current, [id]: text }));

  function commitNumber(field: OptionField, raw: string) {
    const text = raw.trim().replace(",", ".");
    const value = Number(text);
    if (text !== "" && (!Number.isFinite(value) || value < field.min! || value > field.max!)) {
      fail(field.id, `Enter a number from ${field.min} to ${field.max}.`);
      return;
    }
    fail(field.id, undefined);
    setOption(field.id, text === "" ? null : value);
  }

  function commitExtra(key: "super" | "analyse" | "smooth", raw: string) {
    const text = raw.trim();
    if (text !== "" && !isObject(text)) {
      fail(key, 'Write it as a JSON object, like {"cover": 80}.');
      return;
    }
    fail(key, undefined);
    change({ extra: { ...settings.extra, [key]: text } });
  }

  const preset = PRESET_VALUES[settings.preset];
  const algorithm = Number(effectiveValues(settings)["smooth.algo"] ?? 13);
  // RIFE and EMA-VFI make one video and play it at any speed.
  const speedMatters = !pc || pcMethod === "search" || pcMethod === "nvof";

  function changeWho(next: Partial<Smooth>) {
    setSmooth(next);
    videoPlayers.drain();
  }

  function option(field: OptionField) {
    const value = settings.values[field.id];
    const fallback = preset.values[field.id];
    if (field.kind === "number") {
      return (
        <CommitRow
          key={field.id}
          label={field.label}
          hint={field.hint}
          error={errors[field.id]}
          keyboard="numbers-and-punctuation"
          placeholder={fallback === undefined ? "Auto" : String(fallback)}
          value={value === undefined ? "" : String(value)}
          onCommit={(raw) => commitNumber(field, raw)}
        />
      );
    }
    const choices = field.kind === "toggle" ? [{ value: 1, label: "On" }, { value: 0, label: "Off" }] : field.choices!;
    return (
      <SelectRow
        key={field.id}
        label={field.label}
        hint={field.hint}
        value={value === undefined ? "auto" : String(Number(value))}
        options={[
          { value: "auto", label: fallback === undefined ? "Auto" : `Auto: ${choiceText(field, fallback)}` },
          ...choices.map((choice) => ({ value: String(choice.value), label: choice.label })),
        ]}
        onChange={(next) => setOption(field.id, next === "auto" ? null : field.kind === "toggle" ? next === "1" : Number(next))}
      />
    );
  }

  return (
    <>
      <Group
        footer={
          pc
            ? "The PC makes the video with its own Motion settings, sends it here and keeps a copy of it at 1× speed. It has to be reachable."
            : "A change applies the next time a video is opened. A video already this smooth plays as it is."
        }
      >
        <SwitchRow label="Smooth motion" value={on} onChange={(next) => changeWho({ on: next })} />
        <Row label="Made on">
          <Segmented
            label="Made on"
            value={pc ? "pc" : "phone"}
            options={[
              { value: "phone", label: "This phone" },
              { value: "pc", label: "Your PC" },
            ]}
            onChange={(value) => changeWho({ pc: value === "pc" })}
          />
        </Row>
        {pc ? (
          <SelectRow
            label="Algorithm"
            hint={ALGORITHM_CHOICES.find((entry) => entry.id === pcMethod)?.hint}
            value={pcMethod}
            options={ALGORITHM_CHOICES.map((entry) => ({ value: entry.id, label: entry.label, hint: entry.hint }))}
            onChange={(value) => changeWho({ pcMethod: value })}
          />
        ) : (
          <Row label="Quality">
            <Segmented
              label="Quality"
              value={settings.preset}
              options={INTERPOLATION_PRESETS.map((value) => ({ value, label: PRESET_LABELS[value] }))}
              onChange={(value) => change({ preset: value })}
            />
          </Row>
        )}
        <SelectRow
          label="Frame rate"
          value={settings.target}
          // Matching the screen is the PC's; a phone already stops at its own screen's rate.
          options={INTERPOLATION_TARGETS.filter((value) => value !== "screen").map((value) => ({ value, label: TARGET_LABELS[value] }))}
          onChange={(target) => change({ target })}
        />
        {pc ? null : (
          <SelectRow
            label="Picture size"
            hint="A bigger video is scaled down first."
            value={settings.size}
            options={SIZE_LIMITS.map((value) => ({ value, label: SIZE_LIMIT_LABELS[value] }))}
            onChange={(size) => change({ size })}
          />
        )}
        {speedMatters ? (
          <SwitchRow
            label="Match playback speed"
            hint="Makes more frames in slow motion and fewer when sped up, so the screen stays as smooth."
            value={settings.matchSpeed}
            onChange={(matchSpeed) => change({ matchSpeed })}
          />
        ) : null}
        {pc ? null : (
          <SelectRow
            label="Method"
            hint={ALGORITHMS.find((entry) => entry.value === algorithm)?.hint}
            value={String(algorithm)}
            options={ALGORITHMS.map((entry) => ({ value: String(entry.value), label: entry.label, hint: entry.hint }))}
            onChange={(value) => setOption("smooth.algo", Number(value))}
          />
        )}
        {pc ? null : (
          <SwitchRow
            label="Half-size motion search"
            hint="Faster, a little less exact."
            value={phoneHalfSearch(settings)}
            onChange={(halfSearch) => change({ halfSearch })}
          />
        )}
      </Group>

      {settled && !pc ? (
        <>
          <Group title="All settings">
            {GROUPS.map((group) => (
              <Disclosure key={group} label={group}>
                {OPTION_FIELDS.filter((field) => field.group === group && field.id !== "smooth.algo").map(option)}
              </Disclosure>
            ))}
          </Group>

          <Group title="Extra parameters" footer={'Written as open-svpflow reads them, for example {"mask": {"cover": 80}}. They override everything above.'}>
            {EXTRA_FIELDS.map(({ key, label }) => (
              <SheetFieldRow
                key={key}
                label={label}
                title={label}
                empty="Not set"
                placeholder={'{"cover": 80}'}
                note="A JSON object. Leave it empty to use nothing extra."
                value={settings.extra[key] ?? ""}
                validate={(text) => (isObject(text) ? null : 'Write it as a JSON object, like {"cover": 80}.')}
                onCommit={(raw) => commitExtra(key, raw)}
              />
            ))}
          </Group>

          <Group>
            <Row label="Start over" hint="Back to how they came, except the target.">
              <TextButton
                label="Reset"
                accessibilityLabel="Reset all smooth motion settings"
                onPress={() =>
                  confirm({
                    title: "Reset smooth motion settings?",
                    body: "Every smooth motion setting on this phone goes back to how it came, except the target frame rate.",
                    action: "Reset",
                    onConfirm: () => {
                      setErrors({});
                      change({ ...DEFAULT_INTERPOLATION, target: settings.target });
                    },
                  })
                }
              />
            </Row>
          </Group>
        </>
      ) : null}
    </>
  );
}

function isObject(text: string): boolean {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}
