"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { RenameDialog } from "@/components/library/rename-dialog";
import { Button } from "@/components/ui/button";

/** In the place of an account's files, for a folder whose name grabberX can't open: why, and the way out. */
export function OddFolder({ folder }: { folder: string }) {
  const router = useRouter();
  const [renaming, setRenaming] = useState(false);
  return (
    <div className="flex flex-col items-start gap-3 px-5 sm:px-7">
      <p className="m-0 max-w-140 text-body text-ink-2">grabberX can&apos;t open this folder because its name has spaces, commas or other signs it can&apos;t use.</p>
      <Button variant="primary" onClick={() => setRenaming(true)}>
        Rename…
      </Button>
      <RenameDialog folder={renaming ? folder : null} onClose={() => setRenaming(false)} onRenamed={(name) => router.replace(`/library/${encodeURIComponent(name)}`)} />
    </div>
  );
}
