"use client";

import { useEffect, useRef, useState } from "react";
import {
  deleteSmoothCopyAction,
  lsfgStatusAction,
  saveSmoothCacheAction,
  saveSmoothSettingsAction,
  stopSmoothJobAction,
} from "@/app/settings/smooth-actions";
import { DraftRow, SwitchRow, useSavedFlash } from "@/components/setting-fields";
import { SmoothVideos } from "@/components/smooth-videos";
import { useSmoothLibrary } from "@/components/use-smooth-library";
import { Button, SwapLabel } from "@/components/ui/button";
import { Group, Row } from "@/components/ui/group";
import { Notice } from "@/components/ui/notice";
import { Segmented } from "@/components/ui/segmented";
import { Select } from "@/components/ui/select";
import { screenRate, watchScreenRate } from "@/components/screen-rate";
import {
  ALGORITHMS,
  DEFAULT_INTERPOLATION,
  effectiveValues,
  ENGINE_LABELS,
  ENGINES,
  INTERPOLATION_PRESETS,
  INTERPOLATION_TARGETS,
  LSFG_FLOW_SCALES,
  lsfgQuality,
  MOTION_SOURCE_LABELS,
  MOTION_SOURCES,
  OPTION_FIELDS,
  OPTION_GROUPS,
  PRESET_LABELS,
  PRESET_VALUES,
  SIZE_LIMIT_LABELS,
  SIZE_LIMITS,
  TARGET_LABELS,
} from "@grabberx/shared/lib/interpolation";
import type {
  Engine,
  InterpolationPreset,
  InterpolationSettings,
  InterpolationTarget,
  MotionSource,
  OptionField,
  OptionValue,
  SizeLimit,
} from "@grabberx/shared/lib/interpolation";
import { LSFG_HINTS, LSFG_VERSIONS, lsfgNotInDll } from "@grabberx/shared/lib/lsfg";
import type { LsfgVersion } from "@grabberx/shared/lib/lsfg";
import { RIFE_DETAIL_CHOICES, RIFE_DETAIL_HINT, rifeDetailOf } from "@grabberx/shared/lib/rife";
import { SMOOTH_LISTED, smoothCacheSchema } from "@grabberx/shared/lib/smooth-cache";
import type { LsfgStatus, SmoothCacheSettings, SmoothLibrary } from "@grabberx/shared/lib/smooth-cache";
import type { ActionResult } from "@grabberx/shared/lib/spec";

const NVOF_GROUP = "NVIDIA Optical Flow";
/** Groups that only shape open-svpflow's own block search. */
const SEARCH_GROUPS = new Set(["Motion search", "Motion penalties", "Refine", "Accuracy"]);
const EXTRA_FIELDS = [
  { key: "super", label: "Frame preparation" },
  { key: "analyse", label: "Motion search" },
  { key: "smooth", label: "Rendering" },
] as const;

const ENGINE_HINTS: Record<Engine, string> = {
  svpflow: "Smooths a video while it plays.",
  lsfg: "The frame generator from your own copy of Lossless Scaling. Smooths a video while it plays.",
  rife4: "A neural network. Smooths a video while it plays, and needs a strong graphics card.",
};

const CACHE_DEFAULTS = smoothCacheSchema.parse({});

const numberField = (id: string, label: string, hint: string, min: number, max: number, step: number): OptionField => ({
  id,
  group: "",
  label,
  hint,
  kind: "number",
  min,
  max,
  step,
});
const DAYS_FIELD = numberField("days", "Delete after, days", "Counted from when you last watched it. 0 keeps videos until the space is needed.", 0, 3650, 1);

function choiceText(field: OptionField, value: OptionValue): string {
  if (typeof value === "boolean") return value ? "On" : "Off";
  return field.choices?.find((choice) => choice.value === value)?.label ?? String(value);
}

/** A list of values with their names, as a menu takes them. */
const named = <T extends string>(values: readonly T[], labels: Record<T, string>) => values.map((value) => ({ value, label: labels[value] }));

function NumberOption({ field, value, preset, saved, onChange }: { field: OptionField; value: OptionValue | undefined; preset: OptionValue | undefined; saved: boolean; onChange: (value: number | null) => void }) {
  const [error, setError] = useState<string>();
  const [errorOf, setErrorOf] = useState(value);
  if (errorOf !== value) {
    setErrorOf(value);
    setError(undefined);
  }

  function commit(draft: string) {
    const text = draft.trim();
    const next = text === "" ? undefined : Number(text);
    if (next !== undefined && (!Number.isFinite(next) || next < field.min! || next > field.max!)) {
      setError(`Enter a number from ${field.min} to ${field.max}.`);
      return;
    }
    setError(undefined);
    if (next !== value) onChange(next ?? null);
  }

  return (
    <DraftRow
      label={field.label}
      hint={field.hint}
      error={error}
      saved={saved}
      type="number"
      min={field.min}
      max={field.max}
      step={field.step}
      placeholder={preset === undefined ? "Auto" : String(preset)}
      value={value === undefined ? "" : String(value)}
      enter="save"
      onCommit={commit}
    />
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

export function SmoothSettingsForm({
  initial,
  available,
  initialLsfg,
  hasRife,
  initialCache,
  initialLibrary,
}: {
  initial: InterpolationSettings;
  available: boolean;
  initialLsfg: LsfgStatus;
  hasRife: boolean;
  initialCache: SmoothCacheSettings;
  initialLibrary: SmoothLibrary;
}) {
  const [settings, setSettings] = useState(initial);
  const [cache, setCache] = useState(initialCache);
  const [saved, setSaved] = useSavedFlash<string>();
  const [failed, setFailed] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  // Bumped by "Reset all settings", so the extra fields drop text that was never saved.
  const [resets, setResets] = useState(0);
  const [extraError, setExtraError] = useState<{ key: string; text: string } | null>(null);
  const [rate, setRate] = useState<number | null>(null);
  const [lsfg, setLsfg] = useState(initialLsfg);
  const root = useRef<HTMLDivElement>(null);
  const { library, reload } = useSmoothLibrary(initialLibrary, root);
  useEffect(() => {
    void screenRate().then(setRate);
    return watchScreenRate(setRate);
  }, []);
  // Saves go one after another, each on top of the last, so a quick second change keeps the first.
  const latest = useRef(initial);
  const latestCache = useRef(initialCache);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  async function act(run: () => Promise<ActionResult<unknown>>) {
    const result = await run();
    setFailed(result.ok ? null : result.error);
    reload();
  }

  /** Shows `next` at once and saves it behind the saves before it; a failed save puts the old one back. */
  function enqueue<T>(
    key: string,
    ref: React.RefObject<T>,
    show: (value: T) => void,
    next: T,
    store: (value: T) => Promise<ActionResult<unknown>>,
    after?: () => void,
  ) {
    const before = ref.current;
    ref.current = next;
    show(next);
    queue.current = queue.current.then(async () => {
      const result = await store(next);
      setFailed(result.ok ? null : result.error);
      if (result.ok) {
        setSaved(key);
        after?.();
      } else if (ref.current === next) {
        ref.current = before;
        show(before);
      }
    });
  }

  const patch = (key: string, change: Partial<InterpolationSettings>) =>
    enqueue(key, latest, setSettings, { ...latest.current, ...change }, saveSmoothSettingsAction);

  const saveCache = (key: keyof SmoothCacheSettings, value: number | boolean) =>
    // Only what changed: the size limit is set in Storage, and this form's copy of it can be old.
    enqueue(key, latestCache, setCache, { ...latestCache.current, [key]: value }, () => saveSmoothCacheAction({ [key]: value }), reload);

  /** A path to Lossless.dll or a version of LSFG, and then what is found with it. */
  function patchLsfg(change: Partial<Pick<InterpolationSettings, "lsfgDll" | "lsfgVersion">>) {
    patch(Object.keys(change)[0]!, change);
    // Behind the save, so what it looks for is the path just given.
    queue.current = queue.current.then(async () => {
      const result = await lsfgStatusAction();
      if (result.ok) setLsfg(result.data);
    });
  }

  function setOption(id: string, value: OptionValue | null) {
    const values = { ...latest.current.values };
    if (value === null) delete values[id];
    else values[id] = value;
    patch(id, { values });
  }

  const effective = effectiveValues(settings);
  const preset = PRESET_VALUES[settings.preset];
  const nvof = settings.motion === "nvof";
  const algorithm = Number(effective["smooth.algo"] ?? 13);
  const groups = OPTION_GROUPS.filter((group) => (nvof ? !SEARCH_GROUPS.has(group) : group !== NVOF_GROUP));
  const searching = settings.engine === "svpflow";
  const quality = lsfgQuality(settings);
  const missesVersion = lsfg.built && lsfg.dll !== null && !lsfg.versions.includes(settings.lsfgVersion);
  const missing: Record<Engine, string | null> = {
    svpflow: available ? null : "Smooth motion isn't part of this build.",
    lsfg: lsfg.built ? null : "LSFG isn't part of this build.",
    rife4: hasRife ? null : "RIFE isn't part of this build.",
  };
  const unavailable = missing[settings.engine];
  function option(field: OptionField) {
    const value = settings.values[field.id];
    const fallback = preset.values[field.id];
    if (field.kind === "number") {
      return <NumberOption key={field.id} field={field} value={value} preset={fallback} saved={saved === field.id} onChange={(next) => setOption(field.id, next)} />;
    }
    const choices = field.kind === "toggle" ? [{ value: 1, label: "On" }, { value: 0, label: "Off" }] : field.choices!;
    return (
      <Row key={field.id} label={field.label} hint={field.hint} saved={saved === field.id}>
        <Select
          label={field.label}
          value={value === undefined ? "auto" : String(Number(value))}
          options={[
            { value: "auto", label: fallback === undefined ? "Auto" : `Auto: ${choiceText(field, field.kind === "toggle" ? Boolean(fallback) : fallback)}` },
            ...choices.map((choice) => ({ value: String(choice.value), label: choice.label })),
          ]}
          onChange={(next) => setOption(field.id, next === "auto" ? null : field.kind === "toggle" ? next === "1" : Number(next))}
        />
      </Row>
    );
  }

  const matchSpeed = (
    <SwitchRow
      label="Match playback speed"
      hint="More frames in slow motion, fewer when sped up."
      saved={saved === "matchSpeed"}
      checked={settings.matchSpeed}
      onChange={(on) => patch("matchSpeed", { matchSpeed: on })}
    />
  );

  return (
    <div ref={root} className="flex flex-col gap-5">
      {unavailable ? <Notice tone="danger">{unavailable}</Notice> : null}
      {failed ? <Notice tone="danger">{failed}</Notice> : null}
      <Group>
        <Row
          label="Engine"
          info="Turn smooth motion on from a video's controls. A change here applies the next time a video starts."
          hint={ENGINE_HINTS[settings.engine]}
          saved={saved === "engine"}
        >
          <Segmented
            label="Engine"
            size="sm"
            value={settings.engine}
            onChange={(value) => patch("engine", { engine: value as Engine })}
            options={named(ENGINES, ENGINE_LABELS)}
          />
        </Row>
        {settings.engine === "lsfg" ? (
          <Row
            label="LSFG version"
            hint={missesVersion ? lsfgNotInDll(settings.lsfgVersion) : LSFG_HINTS[settings.lsfgVersion]}
            hintTone={missesVersion ? "danger" : undefined}
            saved={saved === "lsfgVersion"}
          >
            <Segmented
              label="LSFG version"
              size="sm"
              value={settings.lsfgVersion}
              onChange={(value) => patchLsfg({ lsfgVersion: value as LsfgVersion })}
              options={[...LSFG_VERSIONS]}
            />
          </Row>
        ) : null}
        {searching ? (
          <Row label="Quality" saved={saved === "preset"}>
            <Segmented
              label="Quality"
              size="sm"
              value={settings.preset}
              onChange={(value) => patch("preset", { preset: value as InterpolationPreset })}
              options={named(INTERPOLATION_PRESETS, PRESET_LABELS)}
            />
          </Row>
        ) : null}
        <Row
          label="Frame rate"
          hint={
            settings.target === "screen"
              ? `Matches the screen the window is on${rate === null ? "" : `: ${rate} Hz`}.`
              : "A video already this smooth plays as it is."
          }
          saved={saved === "target"}
        >
          <Select
            label="Frame rate"
            value={settings.target}
            options={named(INTERPOLATION_TARGETS, TARGET_LABELS)}
            onChange={(value) => patch("target", { target: value as InterpolationTarget })}
          />
        </Row>
        <Row
          label="Picture size"
          info="A bigger video is scaled down first. 4K is too much to smooth while it plays."
          saved={saved === "size"}
        >
          <Select
            label="Picture size"
            value={settings.size}
            options={named(SIZE_LIMITS, SIZE_LIMIT_LABELS)}
            onChange={(value) => patch("size", { size: value as SizeLimit })}
          />
        </Row>
        {matchSpeed}
        {settings.engine === "svpflow" ? (
          <>
            <Row label="Motion from" hint="Optical flow needs an NVIDIA card." saved={saved === "motion"}>
              <Select
                label="Motion from"
                value={settings.motion}
                options={named(MOTION_SOURCES, MOTION_SOURCE_LABELS)}
                onChange={(value) => patch("motion", { motion: value as MotionSource })}
              />
            </Row>
            <Row label="Method" hint={ALGORITHMS.find((entry) => entry.value === algorithm)?.hint} saved={saved === "smooth.algo"}>
              <Select
                label="Method"
                value={String(algorithm)}
                options={ALGORITHMS.map((entry) => ({ value: String(entry.value), label: entry.label }))}
                onChange={(value) => setOption("smooth.algo", Number(value))}
              />
            </Row>
            {nvof ? null : (
              <SwitchRow
                label="Half-size motion search"
                hint="Faster, a little less exact."
                saved={saved === "halfSearch"}
                checked={settings.halfSearch ?? preset.halfSearch}
                onChange={(on) => patch("halfSearch", { halfSearch: on })}
              />
            )}
          </>
        ) : settings.engine === "rife4" ? (
          <Row label="Motion detail" hint={RIFE_DETAIL_HINT} saved={saved === "rifeDetail"}>
            <Select
              label="Motion detail"
              value={String(settings.rifeDetail ?? "auto")}
              options={[...RIFE_DETAIL_CHOICES]}
              onChange={(value) => patch("rifeDetail", { rifeDetail: rifeDetailOf(value) })}
            />
          </Row>
        ) : (
          <>
            <Row label="Motion detail" hint="Lower is faster." info="How much of the picture motion is measured on." saved={saved === "lsfgFlowScale"}>
              <Select
                label="Motion detail"
                value={String(quality.flowScale)}
                options={LSFG_FLOW_SCALES.map((value) => ({ value: String(value), label: value === 1 ? "Full" : `${value * 100}%` }))}
                onChange={(value) => patch("lsfgFlowScale", { lsfgFlowScale: Number(value) })}
              />
            </Row>
            {settings.lsfgVersion === "3.1" ? (
              <SwitchRow
                label="Performance mode"
                hint="Lossless Scaling's lighter network: faster, a little less exact."
                saved={saved === "lsfgPerformance"}
                checked={quality.performance}
                onChange={(on) => patch("lsfgPerformance", { lsfgPerformance: on })}
              />
            ) : null}
            <DraftRow
              wide
              label="Lossless.dll"
              hint={lsfg.dll ? `Found at ${lsfg.dll}` : "Not found. Install Lossless Scaling, or paste the full path to Lossless.dll."}
              saved={saved === "lsfgDll"}
              placeholder="Found automatically"
              value={settings.lsfgDll}
              enter="save"
              onCommit={(path) => {
                if (path.trim() !== latest.current.lsfgDll) patchLsfg({ lsfgDll: path.trim() });
              }}
            />
          </>
        )}
      </Group>

      <SmoothVideos
        library={library}
        limit={SMOOTH_LISTED}
        onStop={(item) => void act(() => stopSmoothJobAction(item.id))}
        onDelete={(item) => void act(() => deleteSmoothCopyAction(item.id))}
      />

      <Group title="Smoothed video cache">
        <SwitchRow
          label="Save smoothed videos to cache"
          info="Saves each video as it plays, so it opens at once next time without smoothing again."
          saved={saved === "keep"}
          checked={cache.keep}
          onChange={(keep) => saveCache("keep", keep)}
        />
        <SwitchRow
          label="Finish skipped videos in the background"
          info="If you seek or close a video part way, grabberX finishes smoothing it after playback stops."
          saved={saved === "finishInBackground"}
          checked={cache.keep && cache.finishInBackground}
          disabled={!cache.keep}
          onChange={(finishInBackground) => saveCache("finishInBackground", finishInBackground)}
        />
        <SwitchRow
          label="Cache videos at other speeds"
          hint="Off, nothing is saved while playback speed isn't 1×."
          saved={saved === "keepSpeeds"}
          checked={cache.keep && cache.keepSpeeds}
          disabled={!cache.keep}
          onChange={(keepSpeeds) => saveCache("keepSpeeds", keepSpeeds)}
        />
        <NumberOption field={DAYS_FIELD} value={cache.days} preset={CACHE_DEFAULTS.days} saved={saved === "days"} onChange={(next) => saveCache("days", Math.round(next ?? CACHE_DEFAULTS.days))} />
      </Group>

      {searching ? (
        <Group>
          <Row label="All open-svpflow settings">
            <Button aria-expanded={all} onClick={() => setAll((open) => !open)}>
              <SwapLabel others={["Show", "Hide"]}>{all ? "Hide" : "Show"}</SwapLabel>
            </Button>
          </Row>
        </Group>
      ) : null}

      {searching && all ? (
        <>
          {groups.map((group) => (
            <Group key={group} title={group}>
              {OPTION_FIELDS.filter((field) => field.group === group && field.id !== "smooth.algo").map(option)}
            </Group>
          ))}
          <Group title="Extra parameters" info={'Written as open-svpflow reads them, for example {"mask": {"cover": 80}}. They override everything above.'}>
            {EXTRA_FIELDS.map(({ key, label }) => (
              <DraftRow
                key={`${key}.${resets}`}
                wide
                label={label}
                error={extraError?.key === key ? extraError.text : undefined}
                saved={saved === `extra.${key}`}
                value={settings.extra[key] ?? ""}
                onCommit={(draft) => {
                  const text = draft.trim();
                  if (text === (latest.current.extra[key] ?? "")) return;
                  if (text !== "" && !isObject(text)) {
                    setExtraError({ key, text: 'Write it as a JSON object, like {"cover": 80}.' });
                    return;
                  }
                  setExtraError(null);
                  patch(`extra.${key}`, { extra: { ...latest.current.extra, [key]: text } });
                }}
              />
            ))}
          </Group>
          <div>
            <Button
              onClick={() => {
                setResets((count) => count + 1);
                setExtraError(null);
                patch("reset", { ...DEFAULT_INTERPOLATION, target: latest.current.target });
              }}
            >
              Reset all settings
            </Button>
          </div>
        </>
      ) : null}

    </div>
  );
}
