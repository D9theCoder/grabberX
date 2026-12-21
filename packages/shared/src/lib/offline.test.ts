import { expect, it } from "vitest";
import { estimateOfflineBytes } from "./offline";

it("counts an original as its own size, and a smaller copy as less", () => {
  const video = { kind: "video", size: 5_000_000, duration: 10 } as const;
  expect(estimateOfflineBytes(video, "original")).toBe(5_000_000);
  expect(estimateOfflineBytes(video, "compact")).toBeLessThan(5_000_000);
});
