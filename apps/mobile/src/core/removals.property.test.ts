import { expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { heldAmong } from "./removals";

const file = fc.record({ folder: fc.constantFrom("alice", "Alice", "bob"), path: fc.constantFrom("Image/1.jpg", "image/1.JPG", "Video/2.mp4") });

holds("the PC hears of exactly the deleted files this phone has of its own", [fc.array(file), fc.array(file)], (deleted, own) => {
  const held = heldAmong(deleted.map(({ folder, path }) => `${folder}/${path}`), own);
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  deleted.forEach((gone, index) => expect(held.includes(index)).toBe(own.some((here) => same(here.folder, gone.folder) && same(here.path, gone.path))));
});
