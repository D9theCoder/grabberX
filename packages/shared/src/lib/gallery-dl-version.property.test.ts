import { describe, expect, it } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { jobSpec } from "@grabberx/shared/testing/arbitraries";
import { buildCommand } from "./command";
import { listsPhotosFirst } from "./gallery-dl-version";
import { isStory } from "./stories";

const SETTINGS = { mediaRoot: "D:\\Media", cookies: { browser: "firefox" as const } };
const isMedia = (url: string) => /^https:\/\/x\.com\/[^/]+\/media$/.test(url);

describe("a gallery-dl that lists photos before videos", () => {
  it("is one of these, by what each release and daily build really did", () => {
    const first = ["1.32.20", "1.32.21", "1.33.0-dev:2026.11.06", "1.33.0-dev:2026.11.12", "1.33.0-dev:2026.11.29\r\n"];
    const together = ["1.32.19", "1.32.22", "1.32.23", "1.33.0", "1.33.0-dev:2026.11.05", "1.33.0-dev:2026.11.30", "1.33.0-dev:2026.12.26", "", "unknown", null];
    expect(first.filter((version) => !listsPhotosFirst(version))).toEqual([]);
    expect(together.filter((version) => listsPhotosFirst(version))).toEqual([]);
  });

  holds("is asked for one kind at a time, each from the list that holds it, and for the same files into the same places", [jobSpec], (spec) => {
    const plain = buildCommand(spec, SETTINGS);
    const steps = buildCommand(spec, { ...SETTINGS, photosFirst: true });
    const media = plain.filter(({ label, argv }) => !isStory(label) && isMedia(argv.at(-1)!));
    if (media.length === 0) {
      expect(steps).toEqual(plain);
      return;
    }
    const posts = steps.filter(({ label }) => !isStory(label));
    expect(posts.map(({ label }) => label)).toEqual(spec.media === "all" ? ["images", "videos"] : [spec.media]);
    for (const { label, argv } of posts) {
      const url = media[0]!.argv.at(-1)!;
      expect(argv.at(-1)).toBe(`${url}?filter=${label === "images" ? "photo" : "video"}`);
      const alone = buildCommand({ ...spec, media: label as "images" | "videos" }, SETTINGS).find((step) => step.label === label)!;
      expect(argv.slice(0, -1)).toEqual(alone.argv.slice(0, -1));
    }
  }, { runs: 300 });

  holds("is the only one whose command changes", [jobSpec, fc.constantFrom(undefined, false)], (spec, photosFirst) => {
    expect(buildCommand(spec, { ...SETTINGS, photosFirst })).toEqual(buildCommand(spec, SETTINGS));
  });
});
