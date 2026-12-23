import { expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { createReloadGate } from "@/lib/refresh";

const OLD = "old";
const NEW = "new";

/** What each reload brings back, and how often the server is asked in between. */
holds("a page reloads at most twice for one version, and again only when it isn't there yet", [fc.array(fc.constantFrom(OLD, NEW, "between"), { minLength: 2, maxLength: 6 }), fc.integer({ min: 1, max: 4 })], (renders, asks) => {
  const gate = createReloadGate(OLD);
  let shown = OLD;
  let reloads = 0;
  for (let round = 0; round < renders.length; round += 1) {
    for (let ask = 0; ask < asks; ask += 1) {
      if (gate.take(NEW, shown)) shown = renders[reloads++]!;
    }
    gate.retry(NEW, shown);
  }
  expect(reloads).toBe(renders[0] === NEW ? 1 : 2);
  // A later change is still taken.
  expect(gate.take("newer", shown)).toBe(true);
});
