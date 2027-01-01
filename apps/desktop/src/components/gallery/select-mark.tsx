import { CheckIcon } from "@/components/icons";
import { cn } from "@/lib/cn";

/** How a selected picture shrinks inside its tile, so the ring and the tick have room of their own. */
export const SELECTED_PICTURE = "transition-[scale] duration-press ease-out";

/** The one mark of a selection, on files and on covers alike: a ring just inside the tile and a round tick. */
export function SelectMark({ selected, corners }: { selected: boolean; corners: string }) {
  return (
    <span aria-hidden="true" className={cn("pointer-events-none absolute inset-0", corners, selected && "shadow-[inset_0_0_0_3px_var(--color-primary)]")}>
      <span
        className={cn(
          "absolute right-1.5 bottom-1.5 flex size-6 items-center justify-center rounded-full transition-colors duration-press",
          selected ? "bg-primary text-on-primary" : "border-2 border-white bg-black/25",
        )}
      >
        {selected ? <CheckIcon className="size-3.5" strokeWidth={2.5} /> : null}
      </span>
    </span>
  );
}
