import type { ReactNode } from "react";
import { useLook } from "./look";
import { Popover } from "./popover";
import { Sheet, SheetGroups } from "./sheet";

/** A list of choices: a sheet from the bottom in Classic, a menu out of its button in Liquid Glass. */
export function Menu({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  const { glass } = useLook();
  if (glass) {
    return (
      <Popover open={open} onClose={onClose}>
        {children}
      </Popover>
    );
  }
  return (
    <Sheet open={open} onClose={onClose}>
      <SheetGroups>{children}</SheetGroups>
    </Sheet>
  );
}
