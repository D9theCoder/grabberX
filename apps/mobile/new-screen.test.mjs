import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path) => readFileSync(new URL(`./src/${path}`, import.meta.url), "utf8");

// The screens can't be drawn in a test, so this reads what tells of a seen post.
describe("New on the phone", () => {
  it("counts a post as seen from the viewer, Favorite and Mark as seen only, never from scrolling", () => {
    const screen = read("gallery/collection-screen.tsx");
    expect(screen.match(/onViewed\?\.\(/g)).toHaveLength(1);
    expect(screen).toMatch(/onLook=\{look\}/);
    const onScroll = /const onScroll = useCallback\([\s\S]*?\n {2}\);/.exec(screen)[0];
    expect(onScroll).not.toMatch(/onViewed|[sS]een/);
    const fresh = read("app/(tabs)/(library)/new.tsx");
    expect(fresh.match(/\bsee\((tiles|waiting)\);/g)).toEqual(["see(tiles);", "see(waiting);"]);
    expect(fresh).toMatch(/onViewed=\{seeOne\}/);
  });
});
