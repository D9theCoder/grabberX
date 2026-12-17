import { PauseIcon } from "@/components/icons";
import { cn } from "@/lib/cn";

/** The word an account carries in the menu and the Library while automatic updates skip it. Loud on purpose. */
export function PausedMark({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex flex-none items-center gap-1 rounded-full bg-warn/15 px-2 py-0.5 text-small leading-none font-semibold text-warn",
        className,
      )}
    >
      <PauseIcon strokeWidth={2.5} className="size-3" />
      Paused
    </span>
  );
}
