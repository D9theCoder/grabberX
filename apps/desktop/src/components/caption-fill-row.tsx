"use client";

import { useEffect, useState } from "react";
import { captionFillAction, startCaptionFillAction, stopCaptionFillAction } from "@/app/library/caption-actions";
import { Button } from "@/components/ui/button";
import { Row } from "@/components/ui/group";
import { captionFillText } from "@grabberx/shared/lib/caption-fill";
import type { CaptionFill } from "@grabberx/shared/lib/caption-fill";

const POLL_MS = 2000;

/** Get captions, and how far it is. The figures are read once the row is there: counting the accounts takes a moment. */
export function CaptionFillRow() {
  const [fill, setFill] = useState<CaptionFill | null>(null);
  const [asking, setAsking] = useState(false);
  const running = fill?.running === true;

  useEffect(() => {
    const read = () => void captionFillAction().then(setFill, () => undefined);
    read();
    if (!running) return;
    const timer = window.setInterval(read, POLL_MS);
    return () => window.clearInterval(timer);
  }, [running]);

  async function press() {
    setAsking(true);
    await (running ? stopCaptionFillAction() : startCaptionFillAction()).then(setFill, () => undefined);
    setAsking(false);
  }

  return (
    <Row label="Captions of older posts" hint={<span aria-live="polite">{fill ? captionFillText(fill) : "Looking at your accounts…"}</span>}>
      <Button loading={asking} disabled={!fill || (!running && fill.left === 0)} onClick={() => void press()}>
        {running ? "Stop" : "Get captions"}
      </Button>
    </Row>
  );
}
