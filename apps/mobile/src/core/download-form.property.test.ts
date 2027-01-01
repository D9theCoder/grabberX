import { describe } from "vitest";
import { FOLDER_PATTERN } from "@grabberx/shared/lib/sites";
import { SITE_IDS } from "@grabberx/shared/lib/spec";
import type { AccountHint } from "@grabberx/shared/lib/spec";
import { fc, holds } from "@grabberx/shared/testing/property";
import { hintLine } from "./download-form";

/** About what fits one line under the account field on a phone 411 dp wide. */
const LINE = 56;
const NOW = new Date("2027-01-01T12:00:00.000Z");

describe("the line under the account field", () => {
  const folder = fc.stringMatching(FOLDER_PATTERN);
  const taken = fc.option(fc.record({ folder, site: fc.constantFrom(...SITE_IDS) }), { nil: undefined });
  const hint = fc.oneof(
    fc.record({
      kind: fc.constant("exists" as const),
      folder,
      files: fc.integer({ min: 0, max: 99_999 }),
      bytes: fc.nat(),
      lastRunAt: fc.option(fc.date({ min: new Date("2015-01-01"), max: NOW, noInvalidDate: true }).map((date) => date.toISOString()), { nil: undefined }),
      collidedWith: taken,
    }),
    fc.record({ kind: fc.constant("new" as const), folder, collidedWith: taken }),
  );
  holds("an answer that comes late fits the one line kept for it", [hint], (answer) => {
    const line = hintLine(answer as AccountHint, undefined, NOW);
    return line !== null && line.text.length <= LINE;
  });
});
