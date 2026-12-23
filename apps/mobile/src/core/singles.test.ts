import { expect, it } from "vitest";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { movedToSingles } from "./singles";

const listed = (account: string, filename: string, size: number): OfflineIndexFile => ({
  id: `${account}/Video/${filename}`, account, folder: "Video", filename, kind: "video", size, mtime: 1, v: `${size}-1`,
});
const own = (folder: string, name: string, size: number, sent: 0 | 1 | 2 = 1) => ({ folder, path: `Video/${name}`, size, sent });

it("follows a file the PC moved to Singles, and nothing else", () => {
  const files = [listed("Singles", "clip.mp4", 10), listed("alice", "a.mp4", 5)];
  const moved = movedToSingles(
    [
      own("example.com_clip", "clip.mp4", 10),
      // Another file of that name, one the PC doesn't have yet, and an account the PC still lists.
      own("example.com_other", "clip.mp4", 11),
      own("example.com_new", "clip.mp4", 10, 0),
      own("Alice", "clip.mp4", 10),
    ],
    files,
  );
  expect([...moved]).toEqual([["example.com_clip", [files[0]]]]);
  expect(movedToSingles([own("example.com_clip", "clip.mp4", 10)], []).size).toBe(0);
});
