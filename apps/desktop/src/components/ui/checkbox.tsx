"use client";

import { Checkbox as KitCheckbox } from "@/components/liquid-glass/controls/Checkbox";
import { useKitValue } from "@/components/ui/use-kit-value";

/** The kit's checkbox, in both looks. Without a `label` it is named by the <label> it sits in. */
export function Checkbox({ label, checked, onChange, disabled }: { label?: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean }) {
  const kit = useKitValue(checked, onChange, disabled);
  const box = <KitCheckbox key={kit.drawing} label="" size="sm" checked={checked} disabled={disabled} onChange={kit.change} />;
  if (!label) return box;
  return (
    <label className="flex w-fit flex-none">
      <span className="sr-only">{label}</span>
      {box}
    </label>
  );
}
