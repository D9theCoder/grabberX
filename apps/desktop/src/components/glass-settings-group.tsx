"use client";

import { DownloadIcon, SearchIcon, StarIcon } from "@/components/icons";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { GlassButtonGroup, GlassButtonGroupItem } from "@/components/liquid-glass/glass-button-group";
import { useClearTint, useGlassSettings } from "@/components/look-provider";
import { SwitchRow } from "@/components/setting-fields";
import { Button } from "@/components/ui/button";
import { GlassSlider } from "@/components/ui/glass";
import { Group, Row } from "@/components/ui/group";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/cn";
import { GLASS_BENDS, GLASS_STYLES, GLASS_SURFACES, GLASS_TEMPOS, glassStyleOf, hasFace, STANDARD_GLASS } from "@grabberx/shared/lib/glass-settings";
import type { GlassSettings } from "@grabberx/shared/lib/glass-settings";

type SliderKey = "transparency" | "frost" | "blur" | "bend" | "edge" | "fringe" | "magnify" | "saturation" | "shine" | "shadow";

const TINTS = [
  { value: "#0a84ff", label: "Blue" },
  { value: "#bf5af2", label: "Purple" },
  { value: "#ff375f", label: "Pink" },
  { value: "#ff9f0a", label: "Orange" },
  { value: "#30d158", label: "Green" },
];

/** `only`: the kind of glass that has it. Hybrid and Frosted are `faced`. */
const SLIDERS: ReadonlyArray<{ key: SliderKey; label: string; max: number; only?: "faced" | "liquid" }> = [
  { key: "transparency", label: "Transparency", max: 100 },
  { key: "frost", label: "Frost", max: 200, only: "faced" },
  { key: "blur", label: "Blur", max: 20, only: "liquid" },
  { key: "bend", label: "Edge bending", max: 200 },
  { key: "edge", label: "Edge width", max: 200, only: "faced" },
  { key: "fringe", label: "Color fringe", max: 100 },
  { key: "magnify", label: "Magnify", max: 100 },
  { key: "saturation", label: "Color strength", max: 200 },
  { key: "shine", label: "Shine", max: 200 },
  { key: "shadow", label: "Shadow", max: 200 },
];

const SWITCHES: ReadonlyArray<{ key: "pointerLight" | "stretch" | "merge" | "followSystem" | "limitFrames"; label: string; hint?: string }> = [
  { key: "pointerLight", label: "Light follows the mouse" },
  { key: "stretch", label: "Buttons stretch when dragged" },
  { key: "merge", label: "Buttons that touch melt together" },
  {
    key: "followSystem",
    label: "Follow Windows' transparency",
    hint: "While Transparency effects are off in Windows, glass is nearly solid.",
  },
  {
    key: "limitFrames",
    label: "Limit glass to about 60 fps",
    hint: "Less work for the graphics card while glass moves. Off, it moves at your screen's own rate.",
  },
];

function valueText(key: SliderKey, value: number): string {
  if (value === STANDARD_GLASS[key]) return "Standard";
  return key === "blur" ? `${value} px` : `${value}%`;
}

export function GlassSettingsGroup() {
  const { settings, change } = useGlassSettings();
  const set = (patch: Partial<GlassSettings>) => change({ ...settings, ...patch });
  const faced = hasFace(settings.surface);
  // Which glass it is stays as chosen: Reset is for how that glass looks.
  const standard = { ...STANDARD_GLASS, surface: settings.surface };
  // What only the other type has is out of sight, so it alone gives Reset nothing to do.
  const hidden = faced ? { blur: 0, bendStyle: "rim" as const } : { frost: 100, edge: 100 };
  const changed = JSON.stringify({ ...settings, ...hidden }) !== JSON.stringify({ ...standard, ...hidden });

  return (
    <Group title="Glass">
      <Preview />
      <Row label="Glass type" info="Hybrid blurs what is behind it and has a bright rim, so words on it stay easy to read. Liquid shows it sharp and bends it more. Frosted is milkier and quieter. Without a graphics card, as over Remote Desktop, glass is drawn plain and these settings change little.">
        <Segmented label="Glass type" size="sm" value={settings.surface} onChange={(value) => set({ surface: value as GlassSettings["surface"] })} options={[...GLASS_SURFACES]} />
      </Row>
      <Row label="Style">
        <Segmented
          label="Style"
          size="sm"
          value={glassStyleOf(settings)}
          onChange={(value) => {
            const style = GLASS_STYLES.find((entry) => entry.value === value);
            if (style) set({ transparency: style.transparency, blur: style.blur, frost: style.frost });
          }}
          options={GLASS_STYLES.map(({ value, label }) => ({ value, label }))}
        />
      </Row>
      <Row label="Tint">
        <Tint value={settings.tint} onChange={(tint) => set({ tint })} />
      </Row>
      {SLIDERS.filter(({ only }) => !only || (only === "faced") === faced).map(({ key, label, max }) => (
        <Row key={key} label={label}>
          <GlassSlider label={label} max={max} value={settings[key]} onChange={(value) => set({ [key]: value })} className="w-48" />
          {/* As wide as its longest text, so the slider never moves. */}
          <span className="w-18 text-right text-small text-ink-2 tabular-nums">{valueText(key, settings[key])}</span>
        </Row>
      ))}
      {faced ? null : (
        <Row label="Bend shape">
          <Segmented label="Bend shape" size="sm" value={settings.bendStyle} onChange={(value) => set({ bendStyle: value as GlassSettings["bendStyle"] })} options={[...GLASS_BENDS]} />
        </Row>
      )}
      <Row label="Tempo" info="How fast menus, lists and labels move. Quick plays the same motion in less time.">
        <Segmented label="Tempo" size="sm" value={settings.tempo} onChange={(value) => set({ tempo: value as GlassSettings["tempo"] })} options={[...GLASS_TEMPOS]} />
      </Row>
      {SWITCHES.map(({ key, label, hint }) => (
        <SwitchRow key={key} label={label} hint={hint} checked={settings[key]} onChange={(on) => set({ [key]: on })} />
      ))}
      <Row label="Standard glass">
        <Button disabled={!changed} onClick={() => change(standard)}>
          Reset
        </Button>
      </Row>
    </Group>
  );
}

/** Glass shows little on a plain page, so here is something for it to bend while the settings are changed. */
function Preview() {
  const tint = useClearTint();
  return (
    <div className="relative isolate h-32 overflow-hidden rounded-t-lg">
      <div aria-hidden="true" className="absolute inset-0 flex">
        {["#0a84ff", "#30d158", "#ffd60a", "#ff9f0a", "#ff375f", "#bf5af2", "#5e5ce6"].map((color) => (
          <span key={color} className="flex-1" style={{ background: color }} />
        ))}
      </div>
      <span aria-hidden="true" className="absolute inset-x-0 top-1/2 -translate-y-1/2 text-center text-[56px] leading-none font-bold tracking-tight text-white/90 select-none">
        grabberX
      </span>
      <div className="relative flex h-full items-center justify-center gap-6">
        <GlassButtonGroup aria-label="Preview buttons" material="clear" tint={tint} size="lg">
          <GlassButtonGroupItem aria-label="Preview search">
            <SearchIcon />
          </GlassButtonGroupItem>
          <GlassButtonGroupItem aria-label="Preview favorite">
            <StarIcon />
          </GlassButtonGroupItem>
          <GlassButtonGroupItem aria-label="Preview download">
            <DownloadIcon />
          </GlassButtonGroupItem>
        </GlassButtonGroup>
        <GlassButton material="clear" tint={tint} size="lg" className={cn("px-8")}>
          Preview
        </GlassButton>
      </div>
    </div>
  );
}

function Tint({ value, onChange }: { value: string | null; onChange: (tint: string | null) => void }) {
  const swatch = "size-6 flex-none cursor-pointer rounded-full border border-line-strong outline-offset-2 aria-checked:outline-2 aria-checked:outline-link";
  const custom = value !== null && !TINTS.some((tint) => tint.value === value);
  return (
    <div role="radiogroup" aria-label="Tint" className="flex items-center gap-2.5">
      <button
        type="button"
        role="radio"
        aria-checked={value === null}
        aria-label="No tint"
        title="No tint"
        onClick={() => onChange(null)}
        className={cn(swatch, "bg-[linear-gradient(to_top_left,transparent_46%,var(--color-danger)_46%_54%,transparent_54%)] bg-surface")}
      />
      {TINTS.map((tint) => (
        <button
          key={tint.value}
          type="button"
          role="radio"
          aria-checked={value === tint.value}
          aria-label={tint.label}
          title={tint.label}
          onClick={() => onChange(tint.value)}
          className={swatch}
          style={{ background: tint.value }}
        />
      ))}
      <input
        type="color"
        aria-label="Another color"
        title="Another color"
        value={value ?? "#808080"}
        onChange={(event) => onChange(event.target.value)}
        className={cn(
          swatch,
          "appearance-none overflow-hidden p-0 [&::-webkit-color-swatch]:rounded-full [&::-webkit-color-swatch]:border-0 [&::-webkit-color-swatch-wrapper]:p-0",
          custom ? "outline-2 outline-link" : "[&::-webkit-color-swatch]:!bg-[conic-gradient(#ff375f,#ffd60a,#30d158,#0a84ff,#bf5af2,#ff375f)]",
        )}
      />
    </div>
  );
}
