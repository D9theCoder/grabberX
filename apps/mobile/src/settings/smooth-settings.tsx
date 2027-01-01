import { getDocumentAsync } from "expo-document-picker";
import { useEffect, useState } from "react";
import {
  ALGORITHM_CHOICES,
  ALGORITHMS,
  DEFAULT_INTERPOLATION,
  effectiveValues,
  ENGINE_LABELS,
  ENGINES,
  INTERPOLATION_PRESETS,
  INTERPOLATION_TARGETS,
  LSFG_FLOW_SCALES,
  lsfgQuality,
  OPTION_FIELDS,
  OPTION_GROUPS,
  phoneHalfSearch,
  PRESET_LABELS,
  SIZE_LIMIT_LABELS,
  SIZE_LIMITS,
  TARGET_LABELS,
} from "@grabberx/shared/lib/interpolation";
import type { InterpolationSettings, OptionField, OptionValue } from "@grabberx/shared/lib/interpolation";
import { LSFG_HINTS, LSFG_VERSIONS } from "@grabberx/shared/lib/lsfg";
import { DEFAULT_PHONE_SPEED_LIMIT, PHONE_SPEED_LIMITS } from "@grabberx/shared/lib/phone-smooth";
import type { PhoneSpeedLimit } from "@grabberx/shared/lib/phone-smooth";
import { RIFE_DETAIL_CHOICES, RIFE_PHONE_DETAIL_HINT, RIFE_PHONE_HINT, rifeDetailOf } from "@grabberx/shared/lib/rife";
import { hasRife, importsLsfg, keepsPlayedCopies, savesPhoneCopies } from "../../modules/smooth-motion";
import { isCharging, isUnmetered } from "../../modules/system";
import type { CopyWinner } from "../core/smooth-copies";
import { useLibrary, useMedia } from "../state/library-context";
import { importLibrary, LSFG_WAITS, removeImported, syncLsfg, useLsfg, usePcLsfg } from "../state/lsfg";
import { videoPlayers } from "../state/media-ready";
import { screenRateLine, setSmooth, useSmooth } from "../state/smooth";
import { retryPhoneCopies, stopPhoneCopies, usePhoneCopiesLine } from "../state/phone-copies";
import { stopKeepingPlayedSmoothed } from "../state/smooth-copies";
import type { KeepPhoneSmoothed, KeepPlayedOn, Smooth } from "../state/storage";
import { useSettled } from "../ui/apple-stack";
import { TextButton } from "../ui/controls";
import { openScreen } from "../ui/go";
import { confirm } from "../ui/overlays";
import { CommitRow, Disclosure, Group, Row, Segmented, SelectRow, SheetFieldRow, SwitchRow } from "../ui/group";

// The phone has no NVIDIA card, so its optical flow is left to the PC.
const GROUPS = OPTION_GROUPS.filter((group) => group !== "NVIDIA Optical Flow");
const EXTRA_FIELDS = [
  { key: "super", label: "Frame preparation" },
  { key: "analyse", label: "Motion search" },
  { key: "smooth", label: "Rendering" },
] as const;

const KEEP_PHONE: { value: KeepPhoneSmoothed; label: string; hint: string }[] = [
  { value: "off", label: "Off", hint: "Only videos captured cleanly while playing are saved." },
  { value: "charging", label: "While charging", hint: "Finishes missed videos while plugged in, so it costs no battery." },
  { value: "always", label: "Always", hint: "Finishes missed videos on battery too." },
];

const COPY_WINNERS: { value: CopyWinner; label: string; hint: string }[] = [
  { value: "pc", label: "Prefer PC copy", hint: "The PC's copy replaces this phone's." },
  { value: "phone", label: "Prefer phone copy", hint: "This phone's copy replaces the PC's." },
  { value: "newest", label: "Newest", hint: "Whichever was made last replaces the other." },
];

const KEEP_PLAYED_ON: { value: KeepPlayedOn; label: string; hint: string }[] = [
  { value: "any", label: "Any network", hint: "As soon as it plays, on any network." },
  { value: "wifi", label: "Wi-Fi only", hint: "One played on mobile data is kept the next time on Wi-Fi." },
];

function choiceText(field: OptionField, value: OptionValue): string {
  if (field.kind === "toggle") return value ? "On" : "Off";
  return field.choices?.find((choice) => choice.value === value)?.label ?? String(value);
}

/** Makes LSFG ready from a Lossless.dll on this phone, for when the PC hasn't done it. */
function LibraryRow({ imported }: { imported: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(job: () => Promise<string | null>) {
    setBusy(true);
    setError(null);
    try {
      setError(await job());
    } catch {
      setError("That didn't work. Try again.");
    }
    videoPlayers.drain();
    setBusy(false);
  }

  const choose = async () => {
    // Android knows no kind of file for a .dll, so it can't show those alone.
    const picked = await getDocumentAsync({ type: "*/*", copyToCacheDirectory: false });
    return picked.canceled ? null : importLibrary(picked.assets[0]!.uri);
  };
  const remove = async () => {
    await removeImported();
    return null;
  };
  return (
    <Row label="Lossless.dll" hint={busy ? "Getting it ready…" : (error ?? (imported ? "Chosen on this phone. The file itself isn't kept." : "Choose it on this phone to use LSFG without your PC."))}>
      {imported ? (
        <TextButton label="Remove" accessibilityLabel="Remove what was made from Lossless.dll" disabled={busy} onPress={() => void run(remove)} />
      ) : (
        <TextButton label="Choose" accessibilityLabel="Choose Lossless.dll" disabled={busy} onPress={() => void run(choose)} />
      )}
    </Row>
  );
}

/** Smooth motion on this phone: whether, where and how well on Motion itself, and with `advanced` everything else, on its page. */
export function SmoothSettings({ advanced = false }: { advanced?: boolean }) {
  const { on, pc, pcMethod, speedLimit, settings, keepPlayed, keepPlayedOn, keepPhoneLive, keepPhone, copyWinner } = useSmooth();
  const phoneCopiesLine = usePhoneCopiesLine();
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

  const phoneValues = effectiveValues({ ...settings, values: {} }, "phone");
  const algorithm = Number(effectiveValues(settings, "phone")["smooth.algo"] ?? 13);
  const lsfg = !pc && settings.engine === "lsfg";
  const rife = !pc && settings.engine === "rife4";
  /** open-svpflow makes the frames, on this phone. */
  const searching = !pc && settings.engine === "svpflow";
  const [engines] = useState(() => ENGINES.filter((engine) => engine !== "rife4" || rife || hasRife()));
  const lsfgVersion = settings.lsfgVersion;
  const shaders = useLsfg(lsfgVersion);
  const { session } = useLibrary();
  const { away } = useMedia();
  const quality = lsfgQuality(settings, "phone");
  const pcProblem = usePcLsfg(away ? null : session, pc && pcMethod === "lsfg4" ? "4" : null);

  // Also on opening this screen, so an update of Lossless Scaling on the PC reaches the phone.
  useEffect(() => {
    if (lsfg && session && !away) void syncLsfg(session, lsfgVersion).then(() => videoPlayers.drain());
  }, [lsfg, lsfgVersion, session, away]);

  function changeWho(next: Partial<Smooth>) {
    setSmooth(next);
    videoPlayers.drain();
  }

  function option(field: OptionField) {
    const value = settings.values[field.id];
    const fallback = phoneValues[field.id];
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

  // LSFG's own parts are looked for here while they are missing, as nothing is smoothed until then.
  const lossless = (
    <Row
      label="Lossless Scaling"
      hint={
        shaders.path
          ? `Ready. It runs your own copy of Lossless Scaling, prepared ${shaders.imported ? "on this phone" : "by your PC"}.`
          : ((away ? null : shaders.error) ?? (shaders.fetching && !away ? "Getting it ready on your PC…" : LSFG_WAITS))
      }
    >
      {shaders.path || shaders.fetching || !session || away ? null : <TextButton label="Try again" accessibilityLabel="Fetch LSFG from the PC again" onPress={() => void syncLsfg(session, lsfgVersion).then(() => videoPlayers.drain())} />}
    </Row>
  );
  if (!advanced) {
    return (
      <Group
        title="Smooth motion"
        info={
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
            hint={pcProblem ?? undefined}
            value={pcMethod}
            options={ALGORITHM_CHOICES.map((entry) => ({ value: entry.id, label: entry.label, hint: entry.hint }))}
            onChange={(value) => changeWho({ pcMethod: value })}
          />
        ) : lsfg ? (
          <SelectRow
            label="Quality"
            hint="How much of the picture motion is measured on. Lower is faster."
            value={String(quality.flowScale)}
            options={LSFG_FLOW_SCALES.map((value) => ({ value: String(value), label: value === 1 ? "Full" : `${value * 100}%` }))}
            onChange={(value) => change({ lsfgFlowScale: Number(value) })}
          />
        ) : rife ? (
          <SelectRow
            label="Quality"
            hint={RIFE_PHONE_DETAIL_HINT}
            value={String(settings.rifeDetail ?? "auto")}
            options={[...RIFE_DETAIL_CHOICES]}
            onChange={(value) => change({ rifeDetail: rifeDetailOf(value) })}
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
        {lsfg && !shaders.path ? lossless : null}
        <Row label="Advanced" hint="Engine, frame rate, playback speed and cache." onPress={() => openScreen("/settings/advanced")} />
      </Group>
    );
  }

  return (
    <>
      <Group title="Making frames">
        {pc ? null : (
          <SelectRow
            label="Engine"
            hint={rife ? RIFE_PHONE_HINT : undefined}
            value={settings.engine}
            options={engines.map((value) => ({ value, label: ENGINE_LABELS[value], hint: value === "rife4" ? RIFE_PHONE_HINT : undefined }))}
            onChange={(engine) => change({ engine })}
          />
        )}
        {lsfg ? (
          <Row label="LSFG version" hint={LSFG_HINTS[lsfgVersion]}>
            <Segmented
              label="LSFG version"
              value={lsfgVersion}
              options={LSFG_VERSIONS.map((value) => ({ value, label: value }))}
              onChange={(value) => change({ lsfgVersion: value })}
            />
          </Row>
        ) : null}
        {lsfg ? lossless : null}
        {lsfg && importsLsfg ? <LibraryRow imported={shaders.imported} /> : null}
        {lsfg && lsfgVersion === "3.1" ? (
          <SwitchRow
            label="Performance mode"
            hint="The lighter network: faster, a little less exact."
            value={quality.performance}
            onChange={(lsfgPerformance) => change({ lsfgPerformance })}
          />
        ) : null}
        <SelectRow
          label="Frame rate"
          hint={settings.target === "screen" ? screenRateLine() : undefined}
          value={settings.target}
          options={INTERPOLATION_TARGETS.map((value) => ({ value, label: TARGET_LABELS[value] }))}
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
        <SwitchRow
          label="Match playback speed"
          info="Makes more frames in slow motion and fewer when sped up, so the screen stays as smooth."
          value={settings.matchSpeed}
          onChange={(matchSpeed) => change({ matchSpeed })}
        />
        {settings.matchSpeed ? (
          <SelectRow
            label="Slow motion limit"
            info="The most frames made for each second of video. A higher limit stays smooth at slower speeds."
            value={String(speedLimit)}
            options={PHONE_SPEED_LIMITS.map((limit) => ({ value: String(limit), label: `${limit} fps` }))}
            onChange={(value) => changeWho({ speedLimit: Number(value) as PhoneSpeedLimit })}
          />
        ) : null}
        {searching ? (
          <SelectRow
            label="Method"
            hint={ALGORITHMS.find((entry) => entry.value === algorithm)?.hint}
            value={String(algorithm)}
            options={ALGORITHMS.map((entry) => ({ value: String(entry.value), label: entry.label, hint: entry.hint }))}
            onChange={(value) => setOption("smooth.algo", Number(value))}
          />
        ) : null}
        {searching ? (
          <SwitchRow
            label="Half-size motion search"
            hint="Faster, a little less exact."
            value={phoneHalfSearch(settings)}
            onChange={(halfSearch) => change({ halfSearch })}
          />
        ) : null}
      </Group>

      {keepsPlayedCopies ? (
        <Group
          title="Smoothed video cache"
          info="Played and saved videos share the limit in Settings → Storage, where they can be cleared. Videos you cache yourself stay until you remove them."
        >
          <SwitchRow
            label="Cache PC-smoothed videos"
            info="Keeps each video your PC smoothed on this phone once you play it, so it plays again without the PC. Those played longest ago go first."
            value={keepPlayed}
            onChange={(next) => {
              setSmooth({ keepPlayed: next });
              // Off means off now, including the one on its way.
              if (!next) stopKeepingPlayedSmoothed();
            }}
          />
          {keepPlayed || (savesPhoneCopies && keepPhoneLive && keepPhone !== "off") ? (
            <SelectRow
              label="Download over"
              info="Which networks the rest of a played video is fetched over."
              value={keepPlayedOn}
              options={KEEP_PLAYED_ON}
              onChange={(next) => {
                setSmooth({ keepPlayedOn: next });
                if (next === "wifi" && isUnmetered() === false) {
                  stopKeepingPlayedSmoothed();
                  // A video being saved smoothed from the PC's original waits for Wi-Fi too.
                  stopPhoneCopies({ keep: true });
                }
              }}
            />
          ) : null}
          {savesPhoneCopies ? (
            <SwitchRow
              label="Cache videos smoothed on this phone"
              hint="Saves each video as it plays, so it is smoothed once."
              value={keepPhoneLive}
              onChange={(next) => {
                setSmooth({ keepPhoneLive: next });
                if (!next) stopPhoneCopies();
                else retryPhoneCopies();
              }}
            />
          ) : null}
          {savesPhoneCopies && keepPhoneLive ? (
            <SelectRow
              label="Finish in background"
              info="When a video isn't played cleanly from start to end, smooths it in the background after playback stops."
              value={keepPhone}
              options={KEEP_PHONE}
              onChange={(next) => {
                setSmooth({ keepPhone: next });
                // Off means off now, including the one being made. Only while charging stops one made on battery.
                if (next === "off") stopPhoneCopies();
                else if (next === "charging" && isCharging() !== true) stopPhoneCopies({ keep: true });
                else retryPhoneCopies();
              }}
            />
          ) : null}
          {savesPhoneCopies && keepPhoneLive && keepPhone !== "off" ? (
            // Always there while background saving is on, so a change of what it says moves nothing.
            <Row label="Waiting to be saved" hint={phoneCopiesLine ?? "Nothing right now."} />
          ) : null}
          {savesPhoneCopies ? (
            <SelectRow
              label="Which copy wins"
              info="When your PC and this phone each have a smoothed copy of a video, one is kept. Videos you cache yourself always stay."
              value={copyWinner}
              options={COPY_WINNERS}
              onChange={(next) => {
                setSmooth({ copyWinner: next });
                retryPhoneCopies();
              }}
            />
          ) : null}
        </Group>
      ) : null}

      {settled && searching ? (
        <>
          <Group title="All settings">
            {GROUPS.map((group) => (
              <Disclosure key={group} label={group}>
                {OPTION_FIELDS.filter((field) => field.group === group && field.id !== "smooth.algo").map(option)}
              </Disclosure>
            ))}
          </Group>

          <Group title="Extra parameters" info={'Written as open-svpflow reads them, for example {"mask": {"cover": 80}}. They override everything above.'}>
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
                onCommit={(raw) => change({ extra: { ...settings.extra, [key]: raw.trim() } })}
              />
            ))}
          </Group>

          <Group>
            <Row label="Start over" hint="Back to the standard settings, except the target.">
              <TextButton
                label="Reset"
                accessibilityLabel="Reset all smooth motion settings"
                onPress={() =>
                  confirm({
                    title: "Reset smooth motion settings?",
                    body: "Every smooth motion setting on this phone returns to its standard value, except the target frame rate.",
                    action: "Reset",
                    onConfirm: () => {
                      setErrors({});
                      setSmooth({ speedLimit: DEFAULT_PHONE_SPEED_LIMIT });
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
