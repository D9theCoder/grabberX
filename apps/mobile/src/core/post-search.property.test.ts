import { describe, expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { postInfoOf } from "@grabberx/shared/lib/post-info";
import type { Listing } from "./listing";
import { newPostsOf } from "./new-posts";
import { postsByDate, searchKind } from "./post-search";

const X_EPOCH = BigInt("1288834974657");
const idAt = (time: number) => ((BigInt(time) - X_EPOCH) << BigInt(22)).toString();
const pad = (value: number) => String(value).padStart(2, "0");

describe("posts by date on the phone", () => {
  holds(
    "a day, month or year finds exactly the posts made in it, without the PC",
    [fc.array(fc.record({ account: fc.constantFrom("ann", "ben"), at: fc.date({ min: new Date(2023, 11, 28), max: new Date(2025, 1, 3), noInvalidDate: true }) }), { maxLength: 12 }), fc.date({ min: new Date(2024, 0, 1), max: new Date(2025, 0, 31), noInvalidDate: true }), fc.constantFrom(1, 2, 3)],
    (posts, day, parts) => {
      const files = posts.map(({ account, at }) => ({ id: `${account}/Image/${idAt(+at)}_1.jpg`, account, folder: "Image", filename: `${idAt(+at)}_1.jpg`, kind: "image", size: 1, mtime: 0 }));
      const listing = { accounts: ["ann", "ben"].map((folder) => ({ folder, site: "x", favorites: [] })), files } as unknown as Listing;
      const typed = [day.getFullYear(), pad(day.getMonth() + 1), pad(day.getDate())].slice(0, parts).join("-");
      expect(searchKind(typed)).toBe("dates");
      const local = (at: Date) => [at.getFullYear(), pad(at.getMonth() + 1), pad(at.getDate())].join("-");
      const wanted = files.filter(({ filename }) => local(postInfoOf(filename, "x")!.date!).startsWith(typed)).map(({ account, filename }) => `${account}/${filename.split("_")[0]}`);
      const found = postsByDate(listing, typed);
      expect([...found].flatMap(([account, keys]) => [...keys].map((key) => `${account}/${key}`)).sort()).toEqual([...new Set(wanted)].sort());
      expect(newPostsOf(listing, found).posts).toBe(new Set(wanted).size);
    },
  );
});
