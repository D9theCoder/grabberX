import { useId } from "react";
import type { InputHTMLAttributes, ReactNode } from "react";
import { InLook } from "@/components/look-provider";
import { FieldInput } from "@/components/ui/field-input";
import { InfoTip } from "@/components/ui/info-tip";
import { SavedMark } from "@/components/ui/saved-mark";
import { ShadcnGroup, ShadcnRow } from "@/components/ui/shadcn";
import { cn } from "@/lib/cn";
import { titleCase } from "@/lib/title-case";

const SEPARATORS =
  "[&>*]:relative [&>*+*]:before:pointer-events-none [&>*+*]:before:absolute [&>*+*]:before:inset-x-3.5 [&>*+*]:before:top-0 [&>*+*]:before:h-px [&>*+*]:before:bg-line [&>*+*]:before:content-['']";

export interface GroupProps {
  /** Section name above the box; also its accessible name. */
  title?: string;
  /** Background on the whole section, behind an ⓘ beside its title. Without a title it goes on a row instead. */
  info?: ReactNode;
  /** A line below the box that is used, not read: a total with its button. */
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
export function Group(props: GroupProps) {
  return <InLook classic={<ClassicGroup {...props} />} shadcn={<ShadcnGroup {...props} />} />;
}

function ClassicGroup({ title, info, foot, children, className }: GroupProps) {
  return (
    <section className={cn("flex min-w-0 flex-col", className)}>
      {title ? (
        <div data-group-title className="flex items-center px-3.5 pb-1.5">
          <h2 className="m-0 text-label font-semibold">
            <Heading text={title} />
          </h2>
          {info ? <InfoTip about={title}>{info}</InfoTip> : null}
        </div>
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
  /** Background, behind an ⓘ beside the name. Only with a label that is plain text. */
  info?: ReactNode;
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

export function Row(props: RowProps) {
  return <InLook classic={<ClassicRow {...props} />} shadcn={<ShadcnRow {...props} />} />;
}

function ClassicRow({ label, info, hint, hintTone = "default", htmlFor, children, className, saved, stacked }: RowProps) {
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
          {info ? <InfoTip about={String(label)}>{info}</InfoTip> : null}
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
  info?: ReactNode;
  hint?: ReactNode;
  error?: string;
  /** For paths and addresses, which need the room: the field goes under the name. */
  wide?: boolean;
  saved?: boolean;
  /** A button beside a wide field. */
  after?: ReactNode;
}

/** A row whose control is one text or number field. */
export function InputRow({ label, info, hint, error, wide, saved, after, type = "text", ...rest }: InputRowProps) {
  const id = useId();
  return (
    <Row
      label={label}
      info={info}
      htmlFor={id}
      saved={saved}
      stacked={wide}
      hint={error ?? hint}
      hintTone={error ? "danger" : "default"}
    >
      <FieldInput
        id={id}
        type={type}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={error ? true : undefined}
        clearable={wide}
        {...rest}
        // A short value gets a box its own size: field-sizing grows the input with what is typed (or its placeholder).
        inputClassName={wide ? undefined : "flex-none! min-w-[3ch]! text-center [field-sizing:content]"}
        shadcnClassName={wide ? "flex-1" : "w-auto min-w-16 text-center [field-sizing:content]"}
        glassClassName={wide ? "min-w-0 flex-1" : "w-auto"}
        className={cn(
          "h-control-sm rounded-sm border border-line-strong bg-surface px-2 text-ink placeholder:text-ink-3 disabled:opacity-40",
          wide ? "min-w-0 flex-1" : "min-w-12 text-center [field-sizing:content]",
          error && "border-danger",
        )}
      />
      {after}
    </Row>
  );
}
