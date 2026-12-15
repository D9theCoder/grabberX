"use client";

import { Checkbox as KitCheckbox } from "@/components/liquid-glass/controls/Checkbox";
import { useShadcn } from "@/components/look-provider";
import { Checkbox as ShadcnCheckbox } from "@/components/shadcn/checkbox";
import { useKitValue } from "@/components/ui/use-kit-value";

/** shadcn's checkbox there, the glass kit's in the other looks. Without a `label` it is named by the <label> it sits in. */
export function Checkbox({ label, checked, onChange, disabled }: { label?: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean }) {
  const shadcn = useShadcn();
  const kit = useKitValue(checked, onChange, disabled);
  if (shadcn) return <ShadcnCheckbox aria-label={label} checked={checked} disabled={disabled} onCheckedChange={(next) => onChange(next)} />;
  const box = <KitCheckbox key={kit.drawing} label="" size="sm" checked={checked} disabled={disabled} onChange={kit.change} />;
  if (!label) return box;
  return (
    <label className="flex w-fit flex-none">
      <span className="sr-only">{label}</span>
      {box}
    </label>
  );
}
