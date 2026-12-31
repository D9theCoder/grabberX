import { fc, holds } from "@grabberx/shared/testing/property";
import { CAPTIONS_AT_ONCE, CAPTIONS_BODY_BYTES } from "@grabberx/shared/lib/phone-captions";
import { offlineRelPath } from "@grabberx/shared/lib/offline";
import { describe, expect } from "vitest";
import { bookOf, captionOf, captionParts, namesOnPhone, notesOf, parseBook, rowsOf, searchCaptions } from "./captions";
import type { Listing } from "./listing";

const ROOTS = ["/data/user/0/app/no_backup/phone/library", "/storage/emulated/0/Pictures/grabberX"];
const id = (post: number) => `180000000000000000${post}`;
const post = fc.record({ account: fc.constantFrom("Ann", "ben"), post: fc.integer({ min: 1, max: 5 }), text: fc.option(fc.constantFrom("Red apple", "green APPLE pie", "berry"), { nil: null }), named: fc.boolean() });

describe("captions on the phone", () => {
  holds("what a download notes down is found by its words and shown with its file, wherever the phone saves", [fc.array(post, { maxLength: 12 }), fc.constantFrom(...ROOTS)], (posts, root) => {
    // gallery-dl noted `.jpg` and then saved a `.png`.
    const pathOf = ({ post: number, named }: (typeof posts)[number], end: string) => (named ? `Image/some name ${number}.${end}` : `Image/${id(number)}_1.${end}`);
    const files = posts.map((one) => ({ folder: one.account, path: pathOf(one, "png") }));
    const lines = posts.map((one) => JSON.stringify({ gx_path: `${root}/${one.account}/${pathOf(one, "jpg")}`, category: "twitter", content: one.text }));
    const notes = notesOf(`${lines.join("\n")}\n{"gx_path": "/st`, namesOnPhone(files));

    const truth = new Map<string, string>();
    for (const one of posts) if (one.text !== null) truth.set(`${one.account}/${pathOf(one, "png")}`, one.text);
    const unique = [...new Map(files.map((file) => [`${file.folder}/${file.path}`, file])).values()];
    const listing = {
      accounts: ["Ann", "ben"].map((folder) => ({ folder, site: "x" })),
      files: unique.map(({ folder, path }) => ({ id: `${folder}/${path}`, account: folder, folder: "Image", filename: path.slice(6), kind: "image", size: 1, mtime: 1, v: "1" })),
    } as unknown as Listing;
    const books = new Map([...notes].map(([folder, book]) => [folder, parseBook(JSON.stringify(rowsOf(book)))]));
    const bookFor = (folder: string) => books.get(folder.toLowerCase()) ?? new Map();
    for (const file of listing.files) expect(captionOf(bookFor(file.account), file, "x")?.caption ?? null).toBe(truth.get(`${file.account}/${offlineRelPath(file.folder, file.filename)}`) ?? null);
    const found = searchCaptions(listing, "apple", bookFor);
    const wanted = listing.files.filter((file) => /apple/i.test(truth.get(file.id) ?? "")).map((file) => file.id);
    expect(found.accounts.reduce((sum, { keys }) => sum + keys.length, 0)).toBe(wanted.length);
    expect(found.noCaptions).toBe(truth.size === 0);
  });

  holds("everything noted goes to the PC, in requests it takes", [fc.array(fc.integer({ min: 0, max: 4000 }), { maxLength: 40 }), fc.integer({ min: 1, max: 60 })], (lengths, times) => {
    const rows = rowsOf(bookOf(Array.from({ length: times }, (_, round) => lengths.map((length, at) => [`${round}-${at}`, "\u5915".repeat(length + 1), null, null])).flat()));
    const parts = captionParts(rows);
    expect(parts.flat()).toEqual(rows);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(CAPTIONS_AT_ONCE);
      expect(new TextEncoder().encode(JSON.stringify({ account: "a".repeat(64), posts: part })).length).toBeLessThan(CAPTIONS_BODY_BYTES);
    }
  });
});
