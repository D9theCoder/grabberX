// ncnn hands the card what it has recorded, and waits for it, each time that grows past a size it chooses by a rough guess of the card. On a
// phone that is every few layers. `motion_in_pieces` (core/network.cpp) already cuts the work into short pieces, so there these waits only cost time.
import { readFileSync, writeFileSync } from "node:fs";

const MARK = "// grabberX: no waits of its own";

const NEVER = `${MARK}
#if __ANDROID_API__
    pending_dispatch_threshold = 0xffffffffu;
#endif
`;

const BEFORE = "    if (cmd.pending_dispatch_total() > pending_dispatch_threshold)\n";

/** What a build of ncnn depends on besides its commit. */
export const WAITS = NEVER;

/** Changes ncnn's `net.cpp`, once. */
export function withoutWaits(file) {
  const text = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  if (text.includes(MARK)) return;
  if (text.split(BEFORE).length !== 2) throw new Error("ncnn waits for the card in another way now: look at scripts/neural/waits.mjs");
  writeFileSync(file, text.replace(BEFORE, () => NEVER + BEFORE));
}
