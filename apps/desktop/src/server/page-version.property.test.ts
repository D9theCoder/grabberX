import { expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { changeAlbumPosts, createAlbum, deleteAlbum, markPostsSeen, renameAlbum, saveResume, setFavorites } from "@/server/gallery-state";
import { pageVersion } from "@/server/page-version";
import { saveSettings } from "@/server/store";
import { fileSandbox, put } from "@/test/kit";

const box = fileSandbox();
let made = 0;
/** What can change, and which pages of the account "alice" show it. */
const CHANGES = {
  "a post is seen": { does: (_album: string, key: string) => markPostsSeen([{ account: "alice", keys: [key], at: Date.now() + 60_000 + made }]), shownBy: ["library", "account:alice"] },
  "a favorite": { does: (_album: string, key: string) => setFavorites("alice", [key], true), shownBy: ["library", "account:alice"] },
  "a new album": { does: () => createAlbum(`Album ${++made}`).then(() => {}), shownBy: ["library"] },
  "an album's name": { does: (album: string) => renameAlbum(album, `Name ${++made}`), shownBy: ["library"] },
  "a post in an album": { does: (album: string, key: string) => changeAlbumPosts(album, [{ account: "alice", key }], true).then(() => {}), shownBy: ["library"] },
  "an album is deleted": { does: (album: string) => deleteAlbum(album), shownBy: ["library"] },
  // It changes all the time while a video plays, and a page that reloads then would take the video away.
  "a place in a video": { does: () => saveResume("alice", "Video/1.mp4", 50, 100), shownBy: [] },
} as const;

holds("an open page is out of date exactly when something it shows has changed", [fc.constantFrom(...(Object.keys(CHANGES) as (keyof typeof CHANGES)[]))], async (what) => {
  await saveSettings({ mediaRoot: box.media });
  await put(box.media, "alice/archive.sqlite3", "");
  const { id } = await createAlbum(`Album ${++made}`);
  const { does, shownBy } = CHANGES[what];
  const pages = ["library", "account:alice", "history"] as const;
  const before = await Promise.all(pages.map(pageVersion));
  expect(await Promise.all(pages.map(pageVersion))).toEqual(before);
  await does(id, `18000000000000${++made}`);
  const after = await Promise.all(pages.map(pageVersion));
  expect(pages.filter((_page, at) => before[at] !== after[at])).toEqual([...shownBy]);
}, { runs: 30, examples: (Object.keys(CHANGES) as (keyof typeof CHANGES)[]).map((what) => [what]) });
