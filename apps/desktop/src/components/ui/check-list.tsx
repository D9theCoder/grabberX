import { Checkbox } from "@/components/ui/checkbox";

/**
 * Things to tick, as rows of the group they sit in rather than a box inside it. Past a few rows the list scrolls by
 * itself; its scrollbar keeps clear of the group's corners (globals.css).
 */
export function CheckList({
  items,
  checked,
  onToggle,
  note,
  noteUnder,
  disabled,
  empty,
}: {
  items: readonly string[];
  checked: (item: string) => boolean;
  onToggle: (item: string, checked: boolean) => void;
  /** A word or two on the right of a row, before its box. */
  note?: (item: string) => string | null | undefined;
  /** The note goes on its own line under the name, cut short where it runs out of room, as the phone shows it. */
  noteUnder?: boolean;
  disabled?: boolean;
  empty: string;
}) {
  if (items.length === 0) {
    return (
      <div data-group-text className="px-3.5 py-3 text-small text-ink-2">
        {empty}
      </div>
    );
  }
  return (
    // Six whole rows, held clear of the box's corners: the scrollbar says there are more.
    <ul data-check-list className="m-0 my-1 flex max-h-60 list-none flex-col overflow-y-auto overscroll-contain p-0">
      {items.map((item) => {
        const text = note?.(item);
        return (
          <li
            key={item}
            className="relative shrink-0 overflow-hidden [&+li]:before:pointer-events-none [&+li]:before:absolute [&+li]:before:inset-x-3.5 [&+li]:before:top-0 [&+li]:before:h-px [&+li]:before:bg-line [&+li]:before:content-[''] glass:[&+li]:before:inset-x-4.5"
          >
            <label className="flex min-h-10 cursor-pointer items-center justify-between gap-3 px-3.5 py-2 glass:px-4.5">
              {noteUnder ? (
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{item}</span>
                  {text ? (
                    <span title={text} className="truncate text-small text-ink-2 tabular-nums">
                      {text}
                    </span>
                  ) : null}
                </span>
              ) : (
                <span className="min-w-0 truncate">{item}</span>
              )}
              <span className="flex flex-none items-center gap-3">
                {text && !noteUnder ? <span className="text-small text-ink-2 tabular-nums">{text}</span> : null}
                <Checkbox checked={checked(item)} disabled={disabled} onChange={(next) => onToggle(item, next)} />
              </span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}
