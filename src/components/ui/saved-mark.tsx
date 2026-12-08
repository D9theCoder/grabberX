import { CheckIcon } from "@/components/icons";

/**
 * "Saved" beside a setting's name. The element is always there at one size, so the word coming and going moves
 * nothing, and a screen reader hears it when it arrives.
 */
export function SavedMark({ on }: { on: boolean }) {
  return (
    <span role="status" className="ml-2 inline-flex h-4 w-14 flex-none items-center gap-1 text-small font-normal text-ink-2">
      {on ? (
        <>
          <CheckIcon className="size-3" strokeWidth={2.25} />
          Saved
        </>
      ) : null}
    </span>
  );
}
