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
import { SmoothVideos } from "@/components/smooth-videos";
import { useSmoothLibrary } from "@/components/use-smooth-library";
import { Alert } from "@/components/ui/alert";
import { Button, SwapLabel } from "@/components/ui/button";
import { Group, InputRow, Row } from "@/components/ui/group";
import { Notice } from "@/components/ui/notice";
import { Segmented } from "@/components/ui/segmented";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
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

const SWITCH_ROW = "min-h-11.5 px-3.5 py-2.5";

const ENGINE_HINTS: Record<Engine, string> = {
  svpflow: "Smooths a video while it plays.",
  lsfg: "The frame generator from your own copy of Lossless Scaling. Smooths a video while it plays.",
  rife: "A neural network, better at bodies, hair and liquid. A video is processed before it plays smoothly.",
  ema: "A heavier neural network, much slower than RIFE. A video is processed before it plays smoothly.",
};

const CACHE_DEFAULTS = smoothCacheSchema.parse({});

const CUT_FIELD: OptionField = {
  id: "cut",
  group: "",
  label: "Scene cut threshold",
  hint: "How different two frames must be to count as a cut, from 0 to 1. Nothing is drawn across a cut. 0 is off.",
  kind: "number",
  min: 0,
  max: 1,
  step: 0.01,
};
const LIMIT_FIELD: OptionField = {
  id: "limitGB",
  group: "",
  label: "Space limit, GB",
  hint: "Past this, the video watched longest ago is deleted first.",
  kind: "number",
  min: 0.1,
  max: 1000,
  step: 0.1,
};
const DAYS_FIELD: OptionField = {
  id: "days",
  group: "",
  label: "Delete after, days",
  hint: "Counted from when you last watched it. 0 keeps videos until the space is needed.",
  kind: "number",
  min: 0,
  max: 3650,
  step: 1,
};

function choiceText(field: OptionField, value: OptionValue): string {
  if (typeof value === "boolean") return value ? "On" : "Off";
  return field.choices?.find((choice) => choice.value === value)?.label ?? String(value);
}

function NumberOption({ field, value, preset, saved, onChange }: { field: OptionField; value: OptionValue | undefined; preset: OptionValue | undefined; saved: boolean; onChange: (value: number | null) => void }) {
  const [draft, setDraft] = useState(value === undefined ? "" : String(value));
  const [error, setError] = useState<string>();
  useEffect(() => {
    setDraft(value === undefined ? "" : String(value));
    setError(undefined);
  }, [value]);

  function commit() {
    const text = draft.trim();
    if (text === "") {
      setError(undefined);
      if (value !== undefined) onChange(null);
      return;
    }
    const next = Number(text);
    if (!Number.isFinite(next) || next < field.min! || next > field.max!) {
      setError(`Enter a number from ${field.min} to ${field.max}.`);
      return;
    }
    setError(undefined);
    if (next !== value) onChange(next);
  }

  return (
    <InputRow
      label={field.label}
      hint={field.hint}
      error={error}
      saved={saved}
      type="number"
      min={field.min}
      max={field.max}
      step={field.step}
      placeholder={preset === undefined ? "Auto" : String(preset)}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
      }}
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

/** A path typed by hand, saved when the field is left. */
function DllPath({ value, status, saved, onChange }: { value: string; status: LsfgStatus; saved: boolean; onChange: (path: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);

  function commit() {
    if (draft.trim() !== value) onChange(draft.trim());
  }

  return (
    <InputRow
      wide
      label="Lossless.dll"
      hint={status.dll ? `Found at ${status.dll}` : "Not found. Install Lossless Scaling, or paste the full path to Lossless.dll."}
      saved={saved}
      placeholder="Found automatically"
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
      }}
    />
  );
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
  const [saved, setSaved] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [extraDraft, setExtraDraft] = useState(initial.extra);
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

  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(null), 1500);
    return () => clearTimeout(timer);
  }, [saved]);

  async function act(run: () => Promise<ActionResult<unknown>>) {
    const result = await run();
    setFailed(result.ok ? null : result.error);
    reload();
  }

  function save(key: string, next: InterpolationSettings) {
    const before = latest.current;
    latest.current = next;
    setSettings(next);
    queue.current = queue.current.then(async () => {
      const result = await saveSmoothSettingsAction(next);
      if (result.ok) {
        setFailed(null);
        setSaved(key);
      } else {
        setFailed(result.error);
        if (latest.current === next) {
          latest.current = before;
          setSettings(before);
        }
      }
    });
  }

  function saveCache(key: keyof SmoothCacheSettings, value: number | boolean) {
    const before = latestCache.current;
    const next = { ...before, [key]: value };
    latestCache.current = next;
    setCache(next);
    queue.current = queue.current.then(async () => {
      const result = await saveSmoothCacheAction(next);
      if (result.ok) {
        setFailed(null);
        setSaved(key);
        reload();
      } else {
        setFailed(result.error);
        if (latestCache.current === next) {
          latestCache.current = before;
          setCache(before);
        }
      }
    });
  }

  const patch = (key: string, change: Partial<InterpolationSettings>) => save(key, { ...latest.current, ...change });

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

  return (
    <div ref={root} className="flex flex-col gap-5">
      {unavailable ? <Notice tone="danger">{unavailable}</Notice> : null}
      {failed ? <Notice tone="danger">{failed}</Notice> : null}
      <Group
        foot={
          live
            ? "Turn smooth motion on from a video's controls. A change here applies the next time a video starts."
            : "Turn smooth motion on from a video's controls to process it. A change here applies to videos processed after it."
        }
      >
        <Row label="Engine" hint={ENGINE_HINTS[settings.engine]} saved={saved === "engine"}>
          <Segmented
            label="Engine"
            size="sm"
            value={settings.engine}
            onChange={(value) => patch("engine", { engine: value as Engine })}
            options={ENGINES.map((value) => ({ value, label: ENGINE_LABELS[value] }))}
          />
        </Row>
        {searching ? (
          <Row label="Quality" saved={saved === "preset"}>
            <Segmented
              label="Quality"
              size="sm"
              value={settings.preset}
              onChange={(value) => patch("preset", { preset: value as InterpolationPreset })}
              options={INTERPOLATION_PRESETS.map((value) => ({ value, label: PRESET_LABELS[value] }))}
            />
          </Row>
        ) : null}
        {settings.engine === "rife" ? (
          <Row label="Model" saved={saved === "rifeModel"}>
            <Select
              label="Model"
              value={settings.rifeModel}
              options={RIFE_MODELS.map((value) => ({ value, label: RIFE_MODEL_LABELS[value] }))}
              onChange={(value) => patch("rifeModel", { rifeModel: value as RifeModel })}
            />
          </Row>
        ) : null}
        {settings.engine === "ema" ? (
          <Row label="Model" saved={saved === "emaModel"}>
            <Select
              label="Model"
              value={settings.emaModel}
              options={EMA_MODELS.map((value) => ({ value, label: EMA_MODEL_LABELS[value] }))}
              onChange={(value) => patch("emaModel", { emaModel: value as EmaModel })}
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
            options={INTERPOLATION_TARGETS.map((value) => ({ value, label: TARGET_LABELS[value] }))}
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
            options={SIZE_LIMITS.map((value) => ({ value, label: SIZE_LIMIT_LABELS[value] }))}
            onChange={(value) => patch("size", { size: value as SizeLimit })}
          />
        </Row>
        {searching ? (
          <>
            <Switch
              className={SWITCH_ROW}
              label="Match playback speed"
              hint="Makes more frames in slow motion and fewer when sped up, so the screen stays as smooth."
              saved={saved === "matchSpeed"}
              checked={settings.matchSpeed}
              onChange={(matchSpeed) => patch("matchSpeed", { matchSpeed })}
            />
            <Row label="Motion from" hint="Optical flow needs an NVIDIA card." saved={saved === "motion"}>
              <Select
                label="Motion from"
                value={settings.motion}
                options={MOTION_SOURCES.map((value) => ({ value, label: MOTION_SOURCE_LABELS[value] }))}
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
              <Switch
                className={SWITCH_ROW}
                label="Half-size motion search"
                hint="Faster, a little less exact."
                saved={saved === "halfSearch"}
                checked={settings.halfSearch ?? preset.halfSearch}
                onChange={(halfSearch) => patch("halfSearch", { halfSearch })}
              />
            )}
          </>
        ) : settings.engine === "lsfg" ? (
          <>
            <Switch
              className={SWITCH_ROW}
              label="Match playback speed"
              hint="Makes more frames in slow motion and fewer when sped up, so the screen stays as smooth."
              saved={saved === "matchSpeed"}
              checked={settings.matchSpeed}
              onChange={(matchSpeed) => patch("matchSpeed", { matchSpeed })}
            />
            <Row label="Motion detail" hint="How much of the picture motion is measured on. Lower is faster." saved={saved === "lsfgFlowScale"}>
              <Select
                label="Motion detail"
                value={String(quality.flowScale)}
                options={LSFG_FLOW_SCALES.map((value) => ({ value: String(value), label: value === 1 ? "Full" : `${value * 100}%` }))}
                onChange={(value) => patch("lsfgFlowScale", { lsfgFlowScale: Number(value) })}
              />
            </Row>
            <Switch
              className={SWITCH_ROW}
              label="Performance mode"
              hint="Lossless Scaling's lighter network: faster, a little less exact."
              saved={saved === "lsfgPerformance"}
              checked={quality.performance}
              onChange={(lsfgPerformance) => patch("lsfgPerformance", { lsfgPerformance })}
            />
            <DllPath value={settings.lsfgDll} status={lsfg} saved={saved === "lsfgDll"} onChange={setDll} />
          </>
        ) : (
          <>
            {settings.engine === "rife" ? (
              <Switch
                className={SWITCH_ROW}
                label="Half-size motion"
                hint="Faster, and better at very large movement."
                saved={saved === "rifeHalfMotion"}
                checked={settings.rifeHalfMotion}
                onChange={(rifeHalfMotion) => patch("rifeHalfMotion", { rifeHalfMotion })}
              />
            ) : (
              <Switch
                className={SWITCH_ROW}
                label="Two passes"
                hint="Also reads each pair of frames turned upside down and averages the two. Twice the time."
                saved={saved === "emaTwice"}
                checked={settings.emaTwice}
                onChange={(emaTwice) => patch("emaTwice", { emaTwice })}
              />
            )}
            <NumberOption
              field={CUT_FIELD}
              value={settings.cut}
              preset={DEFAULT_INTERPOLATION.cut}
              saved={saved === "cut"}
              onChange={(cut) => patch("cut", { cut: cut ?? DEFAULT_INTERPOLATION.cut })}
            />
            <Switch
              className={SWITCH_ROW}
              label="TensorRT"
              hint="NVIDIA's compiler, about twice as fast. It builds once for each video size, which takes a few minutes."
              saved={saved === "tensorrt"}
              checked={settings.tensorrt}
              onChange={(tensorrt) => patch("tensorrt", { tensorrt })}
            />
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
        <Switch
          className={SWITCH_ROW}
          label="Keep videos smoothed while playing"
          hint="open-svpflow and LSFG: they play at once the next time. RIFE and EMA-VFI videos are always kept."
          saved={saved === "keep"}
          checked={cache.keep}
          onChange={(keep) => saveCache("keep", keep)}
        />
        <Switch
          className={SWITCH_ROW}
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
          <Group title="Extra parameters" foot={'Written as open-svpflow reads them, for example {"mask": {"cover": 80}}. They override everything above.'}>
            {EXTRA_FIELDS.map(({ key, label }) => (
              <InputRow
                key={key}
                wide
                label={label}
                error={extraError?.key === key ? extraError.text : undefined}
                saved={saved === `extra.${key}`}
                value={extraDraft[key] ?? ""}
                onChange={(event) => setExtraDraft({ ...extraDraft, [key]: event.target.value })}
                onBlur={() => {
                  const text = (extraDraft[key] ?? "").trim();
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
                setExtraDraft(DEFAULT_INTERPOLATION.extra);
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

function isObject(text: string): boolean {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}
