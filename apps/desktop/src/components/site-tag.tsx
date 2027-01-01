import { useShadcn } from "@/components/look-provider";
import { Badge } from "@/components/shadcn/badge";
import { cn } from "@/lib/cn";
import { siteTagOf } from "@grabberx/shared/lib/album-name";
import type { NamedAlbum } from "@grabberx/shared/lib/album-name";
import { siteDef } from "@grabberx/shared/lib/sites";

/** The website an album is from, in a few letters. Nothing where it isn't known. */
export function SiteTag({ album, onAccent = false, className }: { album: Pick<NamedAlbum, "folder" | "site">; /** On a filled row, which has one ink. */ onAccent?: boolean; className?: string }) {
  const shadcn = useShadcn();
  const tag = siteTagOf(album);
  if (tag === undefined) return null;
  const words = (
    <>
      <span aria-hidden="true">{tag}</span>
      <span className="sr-only">{siteDef(album.site!).label}</span>
    </>
  );
  if (shadcn) return <Badge variant="secondary" data-site-tag className={cn("flex-none", onAccent && "md:bg-current/20 md:text-inherit", className)}>{words}</Badge>;
  return (
    <span data-site-tag className={cn("inline-flex h-4 flex-none items-center rounded-[4px] bg-fill px-1.25 text-[11px] leading-none font-medium text-ink-2", onAccent && "md:bg-current/20 md:text-inherit", className)}>
      {words}
    </span>
  );
}
