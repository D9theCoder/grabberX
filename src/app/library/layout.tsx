import { Suspense } from "react";
import type { ReactNode } from "react";
import { loadLibraryRows } from "@/app/library/library-data";
import { LibrarySidebar } from "@/components/library-sidebar";

export const dynamic = "force-dynamic";

/** The content column has no padding of its own: each page pads itself, so sticky bars can span the column. */
export default function LibraryLayout({ children }: { children: ReactNode }) {
  // Not awaited: the frame draws at once and the sidebar fills in.
  const rows = loadLibraryRows().catch((error: unknown) => {
    console.error("grabberX: could not read the library.", error);
    return [];
  });
  return (
    <div className="flex min-h-[calc(100dvh-var(--spacing)*14-1px)]">
      <div className="hidden w-62 flex-none border-r border-line lg:block">
        <Suspense>
          <LibrarySidebar data={rows} />
        </Suspense>
      </div>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
