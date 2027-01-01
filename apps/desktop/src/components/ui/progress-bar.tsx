import { InLook } from "@/components/look-provider";
import { Progress } from "@/components/shadcn/progress";

/** How far something is, `percent` from 0 to 100. */
export function ProgressBar({ label, percent }: { label: string; percent: number }) {
  return (
    <InLook
      classic={
        <div
          role="progressbar"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="h-1.5 w-full overflow-hidden rounded-full bg-line"
        >
          <div
            className="h-full w-full rounded-full bg-primary transition-transform duration-progress ease-linear"
            style={{ transform: `translateX(${percent - 100}%)` }}
          />
        </div>
      }
      shadcn={<Progress aria-label={label} value={percent} />}
    />
  );
}
