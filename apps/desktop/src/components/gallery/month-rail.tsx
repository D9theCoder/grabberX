import { Fragment } from "react";
import { MONTH_NAMES } from "@grabberx/shared/gallery/sections";
import { cn } from "@/lib/cn";
import { formatCount } from "@grabberx/shared/lib/format";

const BAR_MAX = 54;
const BAR_MIN = 3;

export interface RailMonth {
  id: string;
  year: number;
  month: number;
  posts: number;
}

/** Years, then months with a bar for how many posts each holds. `top` is where the sticky toolbar ends. */
export function MonthRail({
  months,
  current,
  top,
  onPick,
}: {
  months: readonly RailMonth[];
  current: string | null;
  top: number;
  onPick: (id: string) => void;
}) {
  const most = Math.max(1, ...months.map((month) => month.posts));
  return (
    <nav
      aria-label="Jump to month"
      className="sticky hidden w-28 flex-none self-start overflow-y-auto border-l border-line px-2 pt-3 pb-6 lg:block"
      style={{ top, maxHeight: `calc(100dvh - ${top}px)` }}
    >
      {months.map((month, index) => {
        const on = month.id === current;
        const name = MONTH_NAMES[month.month - 1]!;
        return (
          <Fragment key={month.id}>
            {months[index - 1]?.year !== month.year ? (
              <p className="m-0 px-1.5 pt-2 pb-1 text-small font-bold tabular-nums">{month.year}</p>
            ) : null}
            <button
              type="button"
              title={`${name} ${month.year}, ${formatCount(month.posts)} ${month.posts === 1 ? "post" : "posts"}`}
              aria-label={`${name} ${month.year}`}
              aria-current={on ? "true" : undefined}
              onClick={() => onPick(month.id)}
              className={cn(
                "group flex h-6 w-full items-center gap-1.5 rounded-sm px-1.5 text-left text-xs transition-colors duration-press hover:bg-sunken hover:text-ink",
                on ? "font-bold text-ink" : "text-ink-2",
              )}
            >
              <span className="w-7 flex-none">{name.slice(0, 3)}</span>
              <span
                aria-hidden="true"
                className={cn("block h-2 rounded-sm", on ? "bg-ink" : "bg-line-strong group-hover:bg-ink-2")}
                style={{ width: Math.max(BAR_MIN, Math.round((month.posts / most) * BAR_MAX)) }}
              />
            </button>
          </Fragment>
        );
      })}
    </nav>
  );
}
