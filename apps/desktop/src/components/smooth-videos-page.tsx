"use client";

import { useRef, useState } from "react";
import { clearSmoothCopiesAction, deleteSmoothCopyAction, stopSmoothJobAction } from "@/app/settings/smooth-actions";
import { BackLink } from "@/components/back-link";
import { SmoothVideos } from "@/components/smooth-videos";
import { Notice } from "@/components/ui/notice";
import { useSmoothLibrary } from "@/components/use-smooth-library";
import type { SmoothLibrary } from "@grabberx/shared/lib/smooth-cache";
import type { ActionResult } from "@grabberx/shared/lib/spec";

/** Every processed video; Settings lists only the first few. */
export function SmoothVideosPage({ initial }: { initial: SmoothLibrary }) {
  const root = useRef<HTMLDivElement>(null);
  const { library, reload } = useSmoothLibrary(initial, root);
  const [failed, setFailed] = useState<string | null>(null);

  async function act(run: () => Promise<ActionResult<unknown>>) {
    const result = await run();
    setFailed(result.ok ? null : result.error);
    reload();
  }

  return (
    <div ref={root} className="mx-auto flex w-full max-w-150 flex-col gap-5 px-5 py-6 sm:px-6">
      <div className="flex flex-col items-start gap-2">
        <BackLink href="/settings?tab=motion" label="Settings" />
        <h1 className="m-0 text-display">Processed videos</h1>
      </div>
      {failed ? <Notice tone="danger">{failed}</Notice> : null}
      <SmoothVideos
        library={library}
        onStop={(item) => void act(() => stopSmoothJobAction(item.id))}
        onDelete={(item) => void act(() => deleteSmoothCopyAction(item.id))}
        onDeleteAll={() => act(clearSmoothCopiesAction)}
      />
    </div>
  );
}
