"use client";

import { useEffect, useRef, useState } from "react";
import {
  clearSmoothCopiesAction,
  deleteSmoothCopyAction,
  lsfgStatusAction,
  removeAiAction,
  saveSmoothCacheAction,
  saveSmoothSettingsAction,
  setUpAiAction,
  stopAiSetupAction,
  stopSmoothJobAction,
} from "@/app/settings/smooth-actions";
import { DraftRow, SwitchRow, useSavedFlash } from "@/components/setting-fields";
import { SmoothVideos } from "@/components/smooth-videos";
import { useSmoothLibrary } from "@/components/use-smooth-library";
import { Alert } from "@/components/ui/alert";
import { Button, SwapLabel } from "@/components/ui/button";
import { Group, Row } from "@/components/ui/group";
import { Notice } from "@/components/ui/notice";
import { Segmented } from "@/components/ui/segmented";
import { Select } from "@/components/ui/select";
import { screenRate, watchScreenRate } from "@/components/screen-rate";
import { formatBytes } from "@grabberx/shared/lib/format";
import {
  ALGORITHMS,
  DEFAULT_INTERPOLATION,
  effectiveValues,
  EMA_MODEL_LABELS,
  EMA_MODELS,
  ENGINE_LABELS,
  ENGINES,
  INTERPOLATION_PRESETS,
  INTERPOLATION_TARGETS,
  isLiveEngine,
  LSFG_FLOW_SCALES,
  lsfgQuality,
  MOTION_SOURCE_LABELS,
  MOTION_SOURCES,
  OPTION_FIELDS,
  OPTION_GROUPS,
  PRESET_LABELS,
  PRESET_VALUES,
  RIFE_MODEL_LABELS,
  RIFE_MODELS,
  SIZE_LIMIT_LABELS,
  SIZE_LIMITS,
  TARGET_LABELS,
} from "@grabberx/shared/lib/interpolation";
import type {
  EmaModel,
  Engine,
  InterpolationPreset,
  InterpolationSettings,
  InterpolationTarget,
  MotionSource,
  OptionField,
  OptionValue,
  RifeModel,
  SizeLimit,
} from "@grabberx/shared/lib/interpolation";
import { SMOOTH_LISTED, smoothCacheSchema } from "@grabberx/shared/lib/smooth-cache";
import type { AiStatus, LsfgStatus, SmoothCacheSettings, SmoothLibrary } from "@grabberx/shared/lib/smooth-cache";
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
  rife: "A neural network, better at bodies, hair and liquid. A video is processed before it plays smoothly.",
  ema: "A heavier neural network, much slower than RIFE. A video is processed before it plays smoothly.",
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
const CUT_FIELD = numberField("cut", "Scene cut threshold", "How different two frames must be to count as a cut, from 0 to 1. Nothing is drawn across a cut. 0 is off.", 0, 1, 0.01);
const LIMIT_FIELD = numberField("limitGB", "Space limit, GB", "Past this, the video watched longest ago is deleted first.", 0.1, 1000, 0.1);
const DAYS_FIELD = numberField("days", "Delete after, days", "Counted from when you last watched it. 0 keeps videos until the space is needed.", 0, 3650, 1);

function choiceText(field: OptionField, value: OptionValue): string {
  if (typeof value === "boolean") return value ? "On" : "Off";
  return field.choices?.find((choice) => choice.value === value)?.label ?? String(value);
}

/** A list of values with their names, as a menu takes them. */
const named = <T extends string>(values: readonly T[], labels: Record<T, string>) => values.map((value) => ({ value, label: labels[value] }));

function NumberOption({ field, value, preset, saved, onChange }: { field: OptionField; value: OptionValue | undefined; preset: OptionValue | undefined; saved: boolean; onChange: (value: number | null) => void }) {
  const [error, setError] = useState<string>();
  useEffect(() => setError(undefined), [value]);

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

function engineText(status: AiStatus | null): string {
  if (!status) return "Checking…";
  if (status.state === "absent") return "RIFE and EMA-VFI run on PyTorch with TensorRT. About 4 GB to download and 5 GB on disk.";
  if (status.state === "ready") return `Ready, ${formatBytes(status.bytes)} in ${status.folder}`;
  if (status.state === "installing") return `${status.note}${status.bytes > 0 ? `, ${formatBytes(status.bytes)} so far` : ""}`;
  return status.note ?? "";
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
  initialCache,
  initialLibrary,
  aiInstalled,
}: {
  initial: InterpolationSettings;
  available: boolean;
  initialLsfg: LsfgStatus;
  initialCache: SmoothCacheSettings;
  initialLibrary: SmoothLibrary;
  /** Known before the page shows, so the AI engine's box has its place from the start. */
  aiInstalled: boolean;
}) {
  const [settings, setSettings] = useState(initial);
  const [cache, setCache] = useState(initialCache);
  const [removing, setRemoving] = useState(false);
  const [saved, setSaved] = useSavedFlash<string>();
  const [failed, setFailed] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  // Bumped by "Reset all settings", so the extra fields drop text that was never saved.
  const [resets, setResets] = useState(0);
  const [extraError, setExtraError] = useState<{ key: string; text: string } | null>(null);
  const [rate, setRate] = useState<number | null>(null);
  const [lsfg, setLsfg] = useState(initialLsfg);
  const root = useRef<HTMLDivElement>(null);
  const { library, ai, reload } = useSmoothLibrary(initialLibrary, root);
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
    enqueue(key, latestCache, setCache, { ...latestCache.current, [key]: value }, saveSmoothCacheAction, reload);

  function setDll(lsfgDll: string) {
    patch("lsfgDll", { lsfgDll });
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
  const live = isLiveEngine(settings.engine);
  const quality = lsfgQuality(settings);
  const unavailable = searching && !available ? "Smooth motion isn't part of this build." : settings.engine === "lsfg" && !lsfg.built ? "LSFG isn't part of this build." : null;
  const showAi = !live || aiInstalled || (ai !== null && (ai.state === "ready" || ai.state === "installing" || ai.state === "failed"));
  const aiAction = ai?.state === "absent" ? "Download" : ai?.state === "installing" ? "Stop" : ai?.state === "ready" ? "Remove" : ai?.state === "failed" ? "Try again" : null;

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

  /** An on/off setting of this form; `checked` differs from the stored value where a preset fills it in. */
  const toggle = (
    key: "matchSpeed" | "halfSearch" | "lsfgPerformance" | "rifeHalfMotion" | "emaTwice" | "tensorrt",
    label: string,
    hint: string,
    checked: boolean,
  ) => <SwitchRow label={label} hint={hint} saved={saved === key} checked={checked} onChange={(on) => patch(key, { [key]: on })} />;

  const matchSpeed = toggle("matchSpeed", "Match playback speed", "Makes more frames in slow motion and fewer when sped up, so the screen stays as smooth.", settings.matchSpeed);

  const modelRow = <T extends string>(key: "rifeModel" | "emaModel", value: T, values: readonly T[], labels: Record<T, string>) => (
    <Row label="Model" saved={saved === key}>
      <Select<T> label="Model" value={value} options={named(values, labels)} onChange={(next) => patch(key, { [key]: next })} />
    </Row>
  );

  return (
    <div ref={root} className="flex flex-col gap-5">
      {unavailable ? <Notice tone="danger">{unavailable}</Notice> : null}
      {failed ? <Notice tone="danger">{failed}</Notice> : null}
      <Group>
        <Row
          label="Engine"
          info={
            live
              ? "Turn smooth motion on from a video's controls. A change here applies the next time a video starts."
              : "Turn smooth motion on from a video's controls to process it. A change here applies to videos processed after it."
          }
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
        {settings.engine === "rife" ? modelRow<RifeModel>("rifeModel", settings.rifeModel, RIFE_MODELS, RIFE_MODEL_LABELS) : null}
        {settings.engine === "ema" ? modelRow<EmaModel>("emaModel", settings.emaModel, EMA_MODELS, EMA_MODEL_LABELS) : null}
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
          hint={live ? "A bigger video is scaled down first. 4K is too much to smooth while it plays." : "A bigger video is scaled down first, which saves time and graphics memory."}
          saved={saved === "size"}
        >
          <Select
            label="Picture size"
            value={settings.size}
            options={named(SIZE_LIMITS, SIZE_LIMIT_LABELS)}
            onChange={(value) => patch("size", { size: value as SizeLimit })}
          />
        </Row>
        {searching ? (
          <>
            {matchSpeed}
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
            {nvof ? null : toggle("halfSearch", "Half-size motion search", "Faster, a little less exact.", settings.halfSearch ?? preset.halfSearch)}
          </>
        ) : settings.engine === "lsfg" ? (
          <>
            {matchSpeed}
            <Row label="Motion detail" hint="How much of the picture motion is measured on. Lower is faster." saved={saved === "lsfgFlowScale"}>
              <Select
                label="Motion detail"
                value={String(quality.flowScale)}
                options={LSFG_FLOW_SCALES.map((value) => ({ value: String(value), label: value === 1 ? "Full" : `${value * 100}%` }))}
                onChange={(value) => patch("lsfgFlowScale", { lsfgFlowScale: Number(value) })}
              />
            </Row>
            {toggle("lsfgPerformance", "Performance mode", "Lossless Scaling's lighter network: faster, a little less exact.", quality.performance)}
            <DraftRow
              wide
              label="Lossless.dll"
              hint={lsfg.dll ? `Found at ${lsfg.dll}` : "Not found. Install Lossless Scaling, or paste the full path to Lossless.dll."}
              saved={saved === "lsfgDll"}
              placeholder="Found automatically"
              value={settings.lsfgDll}
              enter="save"
              onCommit={(path) => {
                if (path.trim() !== latest.current.lsfgDll) setDll(path.trim());
              }}
            />
          </>
        ) : (
          <>
            {settings.engine === "rife"
              ? toggle("rifeHalfMotion", "Half-size motion", "Faster, and better at very large movement.", settings.rifeHalfMotion)
              : toggle("emaTwice", "Two passes", "Also reads each pair of frames turned upside down and averages the two. Twice the time.", settings.emaTwice)}
            <NumberOption
              field={CUT_FIELD}
              value={settings.cut}
              preset={DEFAULT_INTERPOLATION.cut}
              saved={saved === "cut"}
              onChange={(cut) => patch("cut", { cut: cut ?? DEFAULT_INTERPOLATION.cut })}
            />
            {toggle("tensorrt", "TensorRT", "NVIDIA's compiler, about twice as fast. It builds once for each video size, which takes a few minutes.", settings.tensorrt)}
          </>
        )}
      </Group>

      {showAi ? (
        <Group title="AI engine">
          <Row label="PyTorch and models" hint={engineText(ai)} hintTone={ai?.state === "failed" ? "danger" : "default"}>
            {aiAction ? (
              <Button
                variant={ai?.state === "absent" ? "primary" : "secondary"}
                onClick={() => {
                  if (ai?.state === "ready") setRemoving(true);
                  else void act(ai?.state === "installing" ? stopAiSetupAction : setUpAiAction);
                }}
              >
                <SwapLabel others={["Download", "Stop", "Remove", "Try again"]}>{aiAction}</SwapLabel>
              </Button>
            ) : null}
          </Row>
        </Group>
      ) : null}

      <SmoothVideos
        library={library}
        limit={SMOOTH_LISTED}
        onStop={(item) => void act(() => stopSmoothJobAction(item.id))}
        onDelete={(item) => void act(() => deleteSmoothCopyAction(item.id))}
        onDeleteAll={() => act(clearSmoothCopiesAction)}
      />

      <Group title="Keeping processed videos">
        <SwitchRow
          label="Keep videos smoothed while playing"
          hint="open-svpflow and LSFG: they play at once the next time. RIFE and EMA-VFI videos are always kept."
          saved={saved === "keep"}
          checked={cache.keep}
          onChange={(keep) => saveCache("keep", keep)}
        />
        <SwitchRow
          label="Keep videos made for other speeds"
          hint="Off, nothing is saved while the speed isn't 1×."
          saved={saved === "keepSpeeds"}
          checked={cache.keep && cache.keepSpeeds}
          disabled={!cache.keep}
          onChange={(keepSpeeds) => saveCache("keepSpeeds", keepSpeeds)}
        />
        <NumberOption field={LIMIT_FIELD} value={cache.limitGB} preset={CACHE_DEFAULTS.limitGB} saved={saved === "limitGB"} onChange={(next) => saveCache("limitGB", next ?? CACHE_DEFAULTS.limitGB)} />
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

      <Alert
        open={removing}
        title="Remove the AI engine?"
        confirmLabel="Remove"
        onCancel={() => setRemoving(false)}
        onConfirm={() => {
          setRemoving(false);
          void act(removeAiAction);
        }}
      >
        This frees {formatBytes(ai?.bytes ?? 0)}. RIFE and EMA-VFI stop working until you download it again.
      </Alert>
    </div>
  );
}
