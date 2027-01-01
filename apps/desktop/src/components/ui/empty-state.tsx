import type { ReactNode } from "react";

/** A page or a list with nothing on it yet: why, and in the same place what to do about it. */
export function EmptyState({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="flex max-w-120 flex-col items-start gap-1 text-ink">
      <h2 className="m-0 text-title">{title}</h2>
      <p className="m-0 text-body text-ink-2">{children}</p>
      {action ? <div className="mt-3 flex w-full flex-wrap items-center gap-2">{action}</div> : null}
    </section>
  );
}
