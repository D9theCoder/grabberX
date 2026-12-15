import type { ReactNode } from "react";
import { AlertIcon, CheckIcon, ClockIcon, CrossIcon, StopIcon } from "@/components/icons";
import { InLook } from "@/components/look-provider";
import { Badge } from "@/components/shadcn/badge";
import { Spinner } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import type { RunStatus } from "@grabberx/shared/lib/spec";

export interface StatusProps {
  state: RunStatus;
  /** Quiet detail after the word, e.g. "username · 02:14". */
  children?: ReactNode;
  className?: string;
}

const STATUS = {
  queued: { word: "Queued", Icon: ClockIcon },
  running: { word: "Running", Icon: null },
  stopping: { word: "Stopping", Icon: null },
  done: { word: "Done", Icon: CheckIcon },
  failed: { word: "Failed", Icon: CrossIcon },
  stopped: { word: "Stopped", Icon: StopIcon },
  interrupted: { word: "Interrupted", Icon: AlertIcon },
} as const;

export function Status({ state, children, className }: StatusProps) {
  const { word, Icon } = STATUS[state];
  const shadcn = (
    <span className={cn("inline-flex min-w-0 items-center gap-2 text-small", className)}>
      <Badge variant={state === "failed" ? "destructive" : state === "done" ? "outline" : "secondary"}>
        {Icon ? <Icon data-icon="inline-start" /> : <Spinner />}
        {word}
      </Badge>
      {children ? <span className="truncate text-muted-foreground">{children}</span> : null}
    </span>
  );
  const classic = (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-small font-medium",
        state === "failed" && "text-danger",
        (state === "queued" || state === "stopped" || state === "interrupted") && "text-ink-2",
        className,
      )}
    >
      {Icon ? <Icon strokeWidth={2.25} className="size-3 flex-none" /> : <Spinner />}
      {word}
      {children ? <span className="font-normal text-ink-2">{children}</span> : null}
    </span>
  );
  return <InLook classic={classic} shadcn={shadcn} />;
}
