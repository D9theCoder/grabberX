"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { completeSetup } from "@/app/actions";
import { ArrowDownIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { FieldInput } from "@/components/ui/field-input";
import { Group, Row } from "@/components/ui/group";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";
import type { CookieBrowser } from "@grabberx/shared/lib/spec";
import { useShell } from "@/lib/shell";

type GalleryDlStatus = { ok: true; version: string } | { ok: false; error: string };

export function WelcomeForm({
  desktop = false,
  defaultMediaRoot,
  defaultBrowser,
  galleryDl,
}: {
  desktop?: boolean;
  defaultMediaRoot: string;
  defaultBrowser: CookieBrowser;
  galleryDl: GalleryDlStatus;
}) {
  const router = useRouter();
  const shell = useShell();
  const inShell = desktop || shell !== undefined;
  const [mediaRoot, setMediaRoot] = useState(defaultMediaRoot);
  const [browser, setBrowser] = useState<CookieBrowser>(defaultBrowser);
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();

  async function browse() {
    const picked = await shell?.pickFolder(mediaRoot);
    if (picked) setMediaRoot(picked);
  }

  function finish() {
    setError(null);
    startSaving(async () => {
      const result = await completeSetup({ mediaRoot, browser });
      if (result.ok) router.replace("/");
      else setError(result.error);
    });
  }

  return (
    <div className="flex w-full max-w-115 flex-col items-center text-center">
      <span className="flex size-19 items-center justify-center rounded-[18px] bg-primary text-on-primary shadow-lift">
        <ArrowDownIcon strokeWidth={2} className="size-10" />
      </span>
      <h1 className="m-0 mt-6 text-display">Welcome to grabberX</h1>
      <p className="m-0 mt-2 text-[15px] text-balance text-ink-2">
        Choose where downloads go and which browser you sign in with. You can change both later.
      </p>

      <Group className="mt-8 w-full text-left" foot="Sign in to a site in that browser first. grabberX reads its cookies on every run.">
        <Row label="Library folder" htmlFor={inShell ? undefined : "media-root"} hint={inShell ? <span className="break-all">{mediaRoot}</span> : undefined}>
          {inShell ? (
            <Button onClick={browse}>Change</Button>
          ) : (
            <FieldInput
              id="media-root"
              value={mediaRoot}
              spellCheck={false}
              onChange={(event) => setMediaRoot(event.target.value)}
              clearable
              glassClassName="w-64 max-w-full"
              className="h-control-sm w-64 max-w-full rounded-sm border border-line-strong bg-surface px-2 text-ink"
            />
          )}
        </Row>
        <Row label="Sign in with">
          <Select<CookieBrowser>
            label="Sign in with"
            value={browser}
            onChange={setBrowser}
            options={[
              { value: "firefox", label: "Firefox" },
              { value: "chrome", label: "Chrome" },
              { value: "edge", label: "Edge" },
              { value: "none", label: "None" },
            ]}
          />
        </Row>
      </Group>

      {!galleryDl.ok ? (
        <Notice tone="danger" className="mt-4 text-left">
          {galleryDl.error} You can point to another copy in Settings after this step.
        </Notice>
      ) : null}
      {error ? (
        <Notice tone="danger" className="mt-4 text-left">
          {error}
        </Notice>
      ) : null}

      <Button variant="primary" size="lg" className="mt-7" loading={saving} onClick={finish}>
        Continue
      </Button>
    </div>
  );
}
