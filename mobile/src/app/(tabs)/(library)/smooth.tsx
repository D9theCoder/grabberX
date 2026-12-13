import { router } from "expo-router";
import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import {
  ALGORITHMS,
  DEFAULT_INTERPOLATION,
  effectiveValues,
  INTERPOLATION_PRESETS,
  INTERPOLATION_TARGETS,
  OPTION_FIELDS,
  OPTION_GROUPS,
  PRESET_LABELS,
  PRESET_VALUES,
  SIZE_LIMIT_LABELS,
  SIZE_LIMITS,
  TARGET_LABELS,
} from "@/lib/interpolation";
import type { InterpolationSettings, OptionField, OptionValue } from "@/lib/interpolation";
import { videoPlayers } from "../../../state/media-ready";
import { setSmooth, useSmooth } from "../../../state/smooth";
import { useSettled } from "../../../ui/apple-stack";
import { SecondaryButton } from "../../../ui/controls";
import { CommitRow, Disclosure, Group, Row, Segmented, SelectRow, SwitchRow } from "../../../ui/group";
import { Header, LargeTitle } from "../../../ui/header";
import { Screen, useTopSpace } from "../../../ui/screen";
import { useTabScroll, useTabSpace } from "../../../ui/tab-space";
import { space } from "../../../ui/theme";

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

export default function SmoothScreen() {
  const { on, settings } = useSmooth();
  const tabSpace = useTabSpace();
  const top = useTopSpace();
  const onScroll = useTabScroll();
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
    <Screen keyboard header={<Header back={{ label: "Settings", onPress: () => router.back() }} />}>
      <ScrollView
        contentContainerStyle={[styles.page, { paddingTop: top, paddingBottom: tabSpace + space.section }]}
        keyboardShouldPersistTaps="handled"
        onScroll={onScroll}
        scrollEventThrottle={16}
      >
        <LargeTitle title="Smooth motion" subtitle="Adds frames to videos played on this phone." inset={false} />

        <Group footer="A change applies the next time a video is opened. A video already this smooth plays as it is.">
          <SwitchRow
            label="Smooth motion"
            value={on}
            onChange={(next) => {
              setSmooth({ on: next });
              videoPlayers.drain();
            }}
          />
          <Row label="Quality">
            <Segmented
              label="Quality"
              value={settings.preset}
              options={INTERPOLATION_PRESETS.map((value) => ({ value, label: PRESET_LABELS[value] }))}
              onChange={(value) => change({ preset: value })}
            />
          </Row>
          <SelectRow
            label="Frame rate"
            value={settings.target}
            // Matching the screen is the PC's; a phone already stops at its own screen's rate.
            options={INTERPOLATION_TARGETS.filter((value) => value !== "screen").map((value) => ({ value, label: TARGET_LABELS[value] }))}
            onChange={(target) => change({ target })}
          />
          <SelectRow
            label="Picture size"
            hint="A bigger video is scaled down first."
            value={settings.size}
            options={SIZE_LIMITS.map((value) => ({ value, label: SIZE_LIMIT_LABELS[value] }))}
            onChange={(size) => change({ size })}
          />
          <SwitchRow
            label="Match playback speed"
            hint="Makes more frames in slow motion and fewer when sped up, so the screen stays as smooth."
            value={settings.matchSpeed}
            onChange={(matchSpeed) => change({ matchSpeed })}
          />
          <SelectRow
            label="Method"
            hint={ALGORITHMS.find((entry) => entry.value === algorithm)?.hint}
            value={String(algorithm)}
            options={ALGORITHMS.map((entry) => ({ value: String(entry.value), label: entry.label, hint: entry.hint }))}
            onChange={(value) => setOption("smooth.algo", Number(value))}
          />
          <SwitchRow
            label="Half-size motion search"
            hint="Faster, a little less exact."
            value={settings.halfSearch ?? preset.halfSearch}
            onChange={(halfSearch) => change({ halfSearch })}
          />
        </Group>

        {settled ? (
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
                <CommitRow key={key} wide label={label} error={errors[key]} value={settings.extra[key] ?? ""} onCommit={(raw) => commitExtra(key, raw)} />
              ))}
            </Group>

            <View style={styles.reset}>
              <SecondaryButton
                label="Reset all settings"
                onPress={() => {
                  setErrors({});
                  change({ ...DEFAULT_INTERPOLATION, target: settings.target });
                }}
              />
            </View>
          </>
        ) : null}
      </ScrollView>
    </Screen>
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

const styles = StyleSheet.create({
  page: { paddingHorizontal: space.screen, gap: space.section },
  reset: { alignItems: "flex-start" },
});
