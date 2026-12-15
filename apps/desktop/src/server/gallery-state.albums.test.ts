import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { makeSandbox } from "@/test/kit";
import {
  AlbumError,
  changeAlbumPosts,
  createAlbum,
  deleteAlbum,
  forgetFile,
  getAlbum,
  listAlbums,
  renameAccountState,
  renameAlbum,
  setFavorites,
} from "@/server/gallery-state";

let home = "";
beforeEach(async () => {
  const box = await makeSandbox();
  home = box.home;
  return box.remove;
});

describe("albums", () => {
  it("are made with their first posts, kept in gallery.json, and take each post once", async () => {
    const album = await createAlbum("  Best   of  ", [{ account: "alice", key: "100" }]);
    expect(album.name).toBe("Best of");
    expect(await changeAlbumPosts(album.id, [{ account: "alice", key: "100" }, { account: "bob", key: "7" }], true)).toBe(1);
    const saved = JSON.parse(await readFile(join(home, "gallery.json"), "utf8"));
    expect(saved.albums[0]).toMatchObject({ id: album.id, name: "Best of", posts: [{ account: "alice", key: "100" }, { account: "bob", key: "7" }] });
  });

  it("refuse a blank name and a name already used, whatever its case", async () => {
    await expect(createAlbum("   ")).rejects.toBeInstanceOf(AlbumError);
    const cats = await createAlbum("Cats");
    await expect(createAlbum("cats")).rejects.toThrow('already an album called "cats"');
    const dogs = await createAlbum("Dogs");
    await expect(renameAlbum(dogs.id, "CATS")).rejects.toBeInstanceOf(AlbumError);
    await renameAlbum(cats.id, "Cats and more");
    expect((await listAlbums()).map((album) => album.name)).toEqual(["Cats and more", "Dogs"]);
  });

  it("take posts out, and go without touching favorites", async () => {
    const album = await createAlbum("Mix", [{ account: "alice", key: "1" }, { account: "alice", key: "2" }]);
    await setFavorites("alice", ["1"], true);
    expect(await changeAlbumPosts(album.id, [{ account: "alice", key: "1" }], false)).toBe(1);
    expect((await getAlbum(album.id))?.posts).toEqual([{ account: "alice", key: "2" }]);
    await deleteAlbum(album.id);
    expect(await listAlbums()).toEqual([]);
    const saved = JSON.parse(await readFile(join(home, "gallery.json"), "utf8"));
    expect(saved.accounts.alice.favorites).toEqual(["1"]);
  });

  it("follow an account that is renamed, and lose a file's own entry when it is deleted", async () => {
    const album = await createAlbum("Mix", [{ account: "alice", key: "Image/a.jpg" }, { account: "alice", key: "55" }]);
    await renameAccountState("alice", "alice2");
    expect((await getAlbum(album.id))?.posts).toEqual([{ account: "alice2", key: "Image/a.jpg" }, { account: "alice2", key: "55" }]);
    await forgetFile("alice2", "Image/a.jpg");
    // A post key stays, as for favorites: the post's other files may still be there.
    expect((await getAlbum(album.id))?.posts).toEqual([{ account: "alice2", key: "55" }]);
  });

  it("say so when the album is gone", async () => {
    await expect(changeAlbumPosts("abcdef123456", [{ account: "a", key: "1" }], true)).rejects.toThrow("doesn't exist");
  });
});
