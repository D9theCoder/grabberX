"use server";

import type { CaptionFill } from "@grabberx/shared/lib/caption-fill";
import { captionFiller } from "@/server/caption-fill";

// Plain POSTs anything on 127.0.0.1 can send; none takes anything, and the gateway blocks them all.

export async function captionFillAction(): Promise<CaptionFill> {
  return captionFiller.state();
}

export async function startCaptionFillAction(): Promise<CaptionFill> {
  captionFiller.start();
  return captionFiller.state();
}

export async function stopCaptionFillAction(): Promise<CaptionFill> {
  await captionFiller.stop();
  return captionFiller.state();
}
