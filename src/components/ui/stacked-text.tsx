import { cn } from "@/lib/cn";

/**
 * A description that changes with a choice. Every wording sits in one grid cell and only the current one shows, so the
 * space is always that of the longest and choosing another moves nothing below.
 */
export function StackedText({ current, options }: { current: string; options: ReadonlyArray<{ value: string; text: string }> }) {
  return (
    <span className="grid">
      {options.map((option) => (
        <span key={option.value} className={cn("col-start-1 row-start-1", option.value !== current && "invisible")}>
          {option.text}
        </span>
      ))}
    </span>
  );
}
