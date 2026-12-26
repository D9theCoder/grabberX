"use client";

import { DownloadIcon, SearchIcon, StarIcon } from "@/components/icons";
import { CLEAR_TINT } from "@/components/glass-tuning";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { GlassButtonGroup, GlassButtonGroupItem } from "@/components/liquid-glass/glass-button-group";
import { useGlassSettings } from "@/components/look-provider";
import { SwitchRow } from "@/components/setting-fields";
import { Button } from "@/components/ui/button";
import { GlassSlider } from "@/components/ui/glass";
import { Group, Row } from "@/components/ui/group";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/cn";
import { GLASS_BENDS, GLASS_STYLES, glassStyleOf, STANDARD_GLASS } from "@grabberx/shared/lib/glass-settings";
import type { GlassSettings } from "@grabberx/shared/lib/glass-settings";

const TINTS = [
  { value: "#0a84ff", label: "Blue" },
  { value: "#bf5af2", label: "Purple" },
  { value: "#ff375f", label: "Pink" },
  { value: "#ff9f0a", label: "Orange" },
  { value: "#30d158", label: "Green" },
];

const SLIDERS = [
  { key: "transparency", label: "Transparency", max: 100 },
  { key: "blur", label: "Blur", max: 20 },
  { key: "bend", label: "Edge bending", max: 200 },
  { key: "fringe", label: "Color fringe", max: 100 },
  { key: "magnify", label: "Magnify", max: 100 },
  { key: "saturation", label: "Color strength", max: 200 },
  { key: "shine", label: "Shine", max: 200 },
  { key: "shadow", label: "Shadow", max: 200 },
] as const;

const SWITCHES: ReadonlyArray<{ key: "pointerLight" | "stretch" | "merge" | "highRefresh"; label: string; hint?: string }> = [
  { key: "pointerLight", label: "Light follows the mouse" },
  { key: "stretch", label: "Buttons stretch when dragged" },
  { key: "merge", label: "Buttons that touch melt together" },
  {
    key: "highRefresh",
    label: "Match display refresh rate",
    hint: "Smoother glass animation above 60 Hz; uses more CPU while moving controls.",
  },
];

function valueText(key: (typeof SLIDERS)[number]["key"], value: number): string {
  if (value === STANDARD_GLASS[key]) return "Standard";
  return key === "blur" ? `${value} px` : `${value}%`;
}

export function GlassSettingsGroup() {
  const { settings, change } = useGlassSettings();
  const set = (patch: Partial<GlassSettings>) => change({ ...settings, ...patch });
  const changed = JSON.stringify(settings) !== JSON.stringify(STANDARD_GLASS);

  return (
    <Group title="Glass">
      <Preview />
      <Row label="Style">
        <Segmented
          label="Style"
          size="sm"
          value={glassStyleOf(settings)}
          onChange={(value) => {
            const style = GLASS_STYLES.find((entry) => entry.value === value);
            if (style) set({ transparency: style.transparency, blur: style.blur });
          }}
          options={GLASS_STYLES.map(({ value, label }) => ({ value, label }))}
        />
      </Row>
      <Row label="Tint">
        <Tint value={settings.tint} onChange={(tint) => set({ tint })} />
      </Row>
      {SLIDERS.map(({ key, label, max }) => (
        <Row key={key} label={label}>
          <GlassSlider label={label} max={max} value={settings[key]} onChange={(value) => set({ [key]: value })} className="w-48" />
          {/* As wide as its longest text, so the slider never moves. */}
          <span className="w-18 text-right text-small text-ink-2 tabular-nums">{valueText(key, settings[key])}</span>
        </Row>
      ))}
      <Row label="Bend shape">
        <Segmented label="Bend shape" size="sm" value={settings.bendStyle} onChange={(value) => set({ bendStyle: value as GlassSettings["bendStyle"] })} options={[...GLASS_BENDS]} />
      </Row>
      {SWITCHES.map(({ key, label, hint }) => (
        <SwitchRow key={key} label={label} hint={hint} checked={settings[key]} onChange={(on) => set({ [key]: on })} />
      ))}
      <Row label="Standard glass">
        <Button disabled={!changed} onClick={() => change(STANDARD_GLASS)}>
          Reset
        </Button>
      </Row>
    </Group>
  );
}

/** Glass shows little on a plain page, so here is something for it to bend while the settings are changed. */
function Preview() {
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
        <GlassButtonGroup aria-label="Preview buttons" material="clear" tint={CLEAR_TINT} size="lg">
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
        <GlassButton material="clear" tint={CLEAR_TINT} size="lg" className={cn("px-8")}>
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
