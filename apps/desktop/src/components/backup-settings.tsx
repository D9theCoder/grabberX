"use client";

import { useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Group, Row } from "@/components/ui/group";
import { formatCount } from "@grabberx/shared/lib/format";
import type { ImportedMarks } from "@/lib/marks-import";
import { requestRefresh } from "@/lib/refresh";

const HINT = "Adds what the file holds. Nothing you have is removed.";

function resultText({ favorites, albums, posts }: ImportedMarks): string {
  const parts = [
    favorites > 0 && `${formatCount(favorites)} ${favorites === 1 ? "favorite" : "favorites"}`,
    albums > 0 && `${formatCount(albums)} ${albums === 1 ? "album" : "albums"}`,
    posts > 0 && `${formatCount(posts)} album ${posts === 1 ? "post" : "posts"}`,
  ].filter(Boolean);
  return parts.length > 0 ? `Added ${parts.join(", ")}.` : "Everything in it was here already.";
}

/** Export and import of what the user marked by hand. */
export function BackupSettings() {
  const picker = useRef<HTMLInputElement>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, start] = useTransition();

  function read(file: File) {
    setResult(null);
    start(async () => {
      try {
        const response = await fetch("/api/library/backup", { method: "POST", body: file });
        const body = (await response.json()) as { ok: true; added: ImportedMarks } | { ok: false; error: string };
        setResult(body.ok ? { ok: true, text: resultText(body.added) } : { ok: false, text: body.error });
        if (body.ok) requestRefresh();
      } catch {
        setResult({ ok: false, text: "The file couldn't be imported." });
      }
    });
  }

  return (
    <Group
      title="Favorites and albums"
      info="grabberX also keeps a copy for each of the last 14 days they changed, in the backups folder beside its settings."
    >
      <Row label="Export" hint="Favorites, albums and where you stopped in videos.">
        {/* An attachment, so the page stays where it is. */}
        <form action="/api/library/backup">
          <Button type="submit">Export…</Button>
        </form>
      </Row>
      <Row label="Import" hint={<span role="status">{result?.text ?? HINT}</span>} hintTone={result && !result.ok ? "danger" : undefined}>
        <input
          ref={picker}
          type="file"
          accept="application/json,.json"
          aria-label="File to import"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            // Cleared, so the same file can be chosen again.
            event.target.value = "";
            if (file) read(file);
          }}
        />
        <Button loading={busy} onClick={() => picker.current?.click()}>
          Import…
        </Button>
      </Row>
    </Group>
  );
}
