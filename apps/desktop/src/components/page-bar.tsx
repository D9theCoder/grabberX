import type { ReactNode } from "react";
import { GlassBar } from "@/components/ui/glass";

/** A page's own buttons, above its title. A page without any has no bar: an empty one is a gap that says nothing. In Liquid Glass they float over the page as it scrolls (`data-toolbar` in glass.css). */
export function PageBar({ start, children }: { start?: ReactNode; children?: ReactNode }) {
  return (
    <div data-toolbar="page" className="flex flex-wrap items-center gap-2">
      <GlassBar>
        {start}
        {children ? <div className="ml-auto flex flex-wrap items-center justify-end gap-2">{children}</div> : null}
      </GlassBar>
    </div>
  );
}
