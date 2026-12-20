import type { ReactNode } from "react";
import { AlertIcon, ClockIcon, CrossIcon, InfoIcon } from "@/components/icons";
import { InLook } from "@/components/look-provider";
import { Alert, AlertDescription, AlertTitle } from "@/components/shadcn/alert";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";

export interface NoticeProps {
  tone?: "info" | "warning" | "danger";
  title?: string;
  children?: ReactNode;
  action?: ReactNode;
  /** For a result of something done: it stays until it is closed, or until the next try. */
  onClose?: () => void;
  className?: string;
}

const ICONS = { danger: AlertIcon, warning: ClockIcon, info: InfoIcon } as const;

export function Notice(props: NoticeProps) {
  return <InLook classic={<ClassicNotice {...props} />} shadcn={<ShadcnNotice {...props} />} />;
}

function CloseNotice({ onClose, className }: { onClose: () => void; className: string }) {
  return (
    <Button size="sm" variant="ghost" aria-label="Close" onClick={onClose} className={className}>
      <CrossIcon className="size-3.5" />
    </Button>
  );
}

function ShadcnNotice({ tone = "info", title, children, action, onClose, className }: NoticeProps) {
  const Icon = ICONS[tone];
  return (
    <Alert role={tone === "danger" ? "alert" : "status"} variant={tone === "danger" ? "destructive" : "default"} className={cn(onClose && "pr-10", className)}>
      <Icon />
      {title ? <AlertTitle>{title}</AlertTitle> : null}
      <AlertDescription className={title ? undefined : "col-start-2"}>
        {children}
        {action ? <div className="mt-2">{action}</div> : null}
      </AlertDescription>
      {onClose ? <CloseNotice onClose={onClose} className="absolute top-1 right-1" /> : null}
    </Alert>
  );
}

function ClassicNotice({ tone = "info", title, children, action, onClose, className }: NoticeProps) {
  const Icon = ICONS[tone];
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={cn("grid gap-x-2 text-label text-ink", onClose ? "grid-cols-[16px_minmax(0,1fr)_auto]" : "grid-cols-[16px_minmax(0,1fr)]", className)}
    >
      <Icon
        className={cn(
          "mt-0.5 size-4",
          tone === "info" && "text-ink-2",
          tone === "warning" && "text-warn",
          tone === "danger" && "text-danger",
        )}
      />
      <div>
        {title ? (
          <div className={cn("font-semibold", tone === "warning" && "text-warn", tone === "danger" && "text-danger")}>
            {title}
          </div>
        ) : null}
        {children ? <div className={cn(title && "text-ink-2")}>{children}</div> : null}
        {action ? <div className="mt-1.5">{action}</div> : null}
      </div>
      {onClose ? <CloseNotice onClose={onClose} className="-mt-1.5" /> : null}
    </div>
  );
}
