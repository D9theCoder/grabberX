import { expect, it } from "vitest";
import { fileKey } from "./file-key";

it("tells files and versions apart", () => {
  const keys = new Set(Array.from({ length: 30_000 }, (_, i) => fileKey({ id: `acct/Image/${1_700_000_000 + i}_1.jpg`, v: "a-b" })));
  expect(keys.size).toBe(30_000);
  expect(fileKey({ id: "a", v: "1" })).not.toBe(fileKey({ id: "a", v: "2" }));
});
