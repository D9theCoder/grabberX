import type { ReactNode } from "react";

/** The space beside the sidebar. Each page sets its own width and edges. */
export function PageFrame({ children }: { children: ReactNode }) {
  return <div data-page className="w-full min-w-0 flex-1">{children}</div>;
}
