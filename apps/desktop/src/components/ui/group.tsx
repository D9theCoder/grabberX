import { useId } from "react";
import type { InputHTMLAttributes, ReactNode } from "react";
import { SavedMark } from "@/components/ui/saved-mark";
import { cn } from "@/lib/cn";
import { titleCase } from "@/lib/title-case";

const SEPARATORS =
  "[&>*]:relative [&>*+*]:before:pointer-events-none [&>*+*]:before:absolute [&>*+*]:before:inset-x-3.5 [&>*+*]:before:top-0 [&>*+*]:before:h-px [&>*+*]:before:bg-line [&>*+*]:before:content-['']";

export interface GroupProps {
  /** Section name above the box; also its accessible name. */
  title?: string;
  /** One quiet line below the box. */
  foot?: ReactNode;
  children: ReactNode;
  className?: string;
}

/** Liquid Glass writes section names in title case, as Apple does. */
function Heading({ text }: { text: string }) {
  const titled = titleCase(text);
  if (titled === text) return text;
  return (
    <>
      <span className="glass:hidden">{text}</span>
      <span className="hidden glass:inline">{titled}</span>
    </>
  );
}

/** A rounded box of rows divided by hairlines. */
export function Group({ title, foot, children, className }: GroupProps) {
  return (
    <section className={cn("flex min-w-0 flex-col", className)}>
      {title ? (
        <h2 data-group-title className="m-0 px-3.5 pb-1.5 text-label font-semibold">
          <Heading text={title} />
        </h2>
      ) : null}
      <div data-group-box className={cn("rounded-lg bg-sunken", SEPARATORS)}>
        {children}
      </div>
      {foot ? (
        <div data-group-foot className="px-3.5 pt-1.5 text-small text-ink-2">
          {foot}
        </div>
      ) : null}
    </section>
  );
}

export interface RowProps {
  label: ReactNode;
  hint?: ReactNode;
  hintTone?: "default" | "danger";
  /** Names the control the label belongs to. */
  htmlFor?: string;
  /** The control or value on the right. */
  children?: ReactNode;
  className?: string;
  /** For a setting that saves as it changes: true shows "Saved" beside the name. The place is kept while false. */
  saved?: boolean;
  /** The control goes under the name, at the row's width: for what needs the room. */
  stacked?: boolean;
}

export function Row({ label, hint, hintTone = "default", htmlFor, children, className, saved, stacked }: RowProps) {
  const Label = htmlFor ? "label" : "div";
  return (
    <div
      data-row
      className={cn(
        "flex min-h-11.5 items-center justify-between gap-x-4 gap-y-2 px-3.5 py-2.5",
        stacked ? "flex-col items-stretch justify-center" : "flex-wrap",
        className,
      )}
    >
      {/* A long hint wraps beside the control; the control drops below only when the name has no room left. */}
      <div className={cn("min-w-0", !stacked && "grow basis-56")}>
        <div className="flex items-start">
          <Label htmlFor={htmlFor} className="block min-w-0 break-words">
            {label}
          </Label>
          {saved === undefined ? null : <SavedMark on={saved} />}
        </div>
        {hint ? <div className={cn("text-small", hintTone === "danger" ? "text-danger" : "text-ink-2")}>{hint}</div> : null}
      </div>
      {children ? <div className={cn("flex min-w-0 max-w-full items-center gap-2.5", !stacked && "ml-auto")}>{children}</div> : null}
    </div>
  );
}

export interface InputRowProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "className" | "id"> {
  label: string;
  hint?: ReactNode;
  error?: string;
  /** For paths and addresses, which need the room: the field goes under the name. */
  wide?: boolean;
  saved?: boolean;
  /** A button beside a wide field. */
  after?: ReactNode;
}

/** A row whose control is one text or number field. */
export function InputRow({ label, hint, error, wide, saved, after, type = "text", ...rest }: InputRowProps) {
  const id = useId();
  return (
    <Row
      label={label}
      htmlFor={id}
      saved={saved}
      stacked={wide}
      hint={error ?? hint}
      hintTone={error ? "danger" : "default"}
    >
      <input
        id={id}
        type={type}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={error ? true : undefined}
        {...rest}
        className={cn(
          "h-control-sm rounded-sm border border-line-strong bg-surface px-2 text-ink placeholder:text-ink-3 disabled:opacity-40",
          wide ? "min-w-0 flex-1" : "w-28 text-right",
          error && "border-danger",
        )}
      />
      {after}
    </Row>
  );
}
