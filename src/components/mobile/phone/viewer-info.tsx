import { postInfoOf } from "@/components/gallery/format";
import { MONTH_NAMES } from "@/components/gallery/sections";
import type { ViewerFile } from "@/components/gallery/sections";
import { ExternalIcon } from "@/components/icons";
import { formatBytes } from "@/lib/format";

function dateOf(file: ViewerFile): Date {
  return postInfoOf(file.item.name, file.site)?.date ?? new Date(file.item.mtimeMs);
}

function timeOf(date: Date): string {
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function viewerTitle(file: ViewerFile): { day: string; sub: string } {
  const date = dateOf(file);
  const year = date.getFullYear() === new Date().getFullYear() ? "" : ` ${date.getFullYear()}`;
  const part = file.parts > 1 ? `, ${file.part + 1} of ${file.parts}` : "";
  return { day: `${date.getDate()} ${MONTH_NAMES[date.getMonth()]}${year}`, sub: `${timeOf(date)}${part}` };
}

export function ViewerDetails({ file, size }: { file: ViewerFile; size: { width: number; height: number } | null }) {
  const date = dateOf(file);
  const url = postInfoOf(file.item.name, file.site)?.url;
  return (
    <div className="flex flex-col gap-2.5 rounded-t-lg border-t border-line-strong bg-surface px-4 pt-2 pb-3 text-ink [--focus:var(--color-ink)]">
      <span aria-hidden="true" className="h-1 w-9 self-center rounded-full bg-line-strong" />
      <p className="m-0 text-title">
        {date.getDate()} {MONTH_NAMES[date.getMonth()]} {date.getFullYear()}, {timeOf(date)}
      </p>
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-small">
        <dt className="text-ink-2">Account</dt>
        <dd className="m-0 font-mono break-all">{file.account}</dd>
        <dt className="text-ink-2">Post</dt>
        <dd className="m-0 tabular-nums">
          {file.part + 1} of {file.parts} {file.parts === 1 ? "file" : "files"}
        </dd>
        {size ? (
          <>
            <dt className="text-ink-2">Dimensions</dt>
            <dd className="m-0 tabular-nums">
              {size.width} × {size.height}
            </dd>
          </>
        ) : null}
        <dt className="text-ink-2">Size</dt>
        <dd className="m-0 tabular-nums">{formatBytes(file.item.size)}</dd>
        <dt className="text-ink-2">File</dt>
        <dd className="m-0 font-mono break-all">{file.item.name}</dd>
      </dl>
      {url ? (
        <a
          href={url}
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex min-h-11 items-center gap-1 self-start text-body font-semibold underline underline-offset-4"
        >
          Open the post
          <ExternalIcon className="size-4" />
        </a>
      ) : null}
    </div>
  );
}
