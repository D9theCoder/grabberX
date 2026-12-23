import { expect, it } from "vitest";
import { describeUpdateLimit } from "./update-limits";

it("says what the limit gets in plain words", () => {
  expect(describeUpdateLimit({ kind: "newest", files: 1 })).toBe("the newest file");
  expect(describeUpdateLimit({ kind: "between", from: "2026-01-01", to: "2026-06-30" })).toBe("posts from 2026-01-01 to 2026-06-30");
  expect(describeUpdateLimit({ kind: "between", to: "2025-12-31" })).toBe("posts up to 2025-12-31");
});
