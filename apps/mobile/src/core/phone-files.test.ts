import { afterEach, describe, expect, it } from "vitest";
import type { PhoneFile } from "../../modules/phone-downloads";
import { originalSource, thumbSources } from "./api";
import { filesByAccount } from "./library";
import { withDuration } from "./listing";
import type { Listing } from "./listing";
import { deletePlan, deleteWords, isPhoneOnly, mergePhoneFiles, phoneCopyOf } from "./phone-files";

const file = (path: string, over: Partial<PhoneFile> = {}): PhoneFile => ({
  folder: "alice",
  path,
  site: "x",
  size: 100,
  mtime: 1_700_000_000_000,
  uri: `file:///library/alice/${path}`,
  sent: 0,
  width: 10,
  height: 20,
  thumb: `file:///thumbs/${path.length}.jpg`,
  ...over,
});
const entry = (account: string, filename: string) => ({
  id: `${account}/Image/${filename}`,
  account,
  folder: "Image",
  filename,
  kind: "image" as const,
  size: 5,
  mtime: 1,
  v: "5-1",
});
const listing: Listing = {
  version: "1",
  fetchedAt: 1,
  accounts: [{ folder: "alice", site: "x", layout: "byType", imageCount: 1, videoCount: 0, totalBytes: 5, favorites: ["1"] }],
  files: [entry("alice", "1_1.jpg")],
};
const session = { baseUrl: "http://pc", token: "t" };

afterEach(() => void mergePhoneFiles(null, []));

describe("mergePhoneFiles", () => {
  it("adds what only the phone has, also before the PC has answered, and nothing where there is nothing", () => {
    expect(mergePhoneFiles(listing, [])).toBe(listing);
    expect(mergePhoneFiles(null, [])).toBeNull();
    expect(mergePhoneFiles(listing, [file("Image/1_1.jpg")])).toBe(listing);
    expect(isPhoneOnly("alice/Image/1_1.jpg")).toBe(false);
    expect(phoneCopyOf("alice/Image/1_1.jpg")).not.toBeNull();

    const merged = mergePhoneFiles(listing, [file("Image/2_1.jpg"), file("Video/3_1.mp4", { folder: "bob", seconds: 4 })])!;
    expect(merged.accounts.map(({ folder, imageCount, videoCount, totalBytes }) => [folder, imageCount, videoCount, totalBytes])).toEqual([
      ["alice", 2, 0, 105],
      ["bob", 0, 1, 100],
    ]);
    expect(merged.accounts[0]!.favorites).toEqual(["1"]);
    expect(filesByAccount(merged).get("bob")![0]).toMatchObject({ id: "bob/Video/3_1.mp4", kind: "video", duration: 4, folder: "Video" });
    expect(isPhoneOnly("bob/Video/3_1.mp4")).toBe(true);
    expect(listing.accounts).toHaveLength(1);

    const own = file("Image/2_1.jpg");
    const first = mergePhoneFiles(null, [own])!;
    expect(mergePhoneFiles(null, [{ ...own, sent: 1 }])!.files[0]).toBe(first.files[0]);
    expect(mergePhoneFiles(null, [{ ...own, size: 7 }])!.files[0]).not.toBe(first.files[0]);
  });

  it("backfills video duration from phone files and playback via withDuration", () => {
    const videoListing: Listing = {
      version: "1",
      fetchedAt: 1,
      accounts: [{ folder: "alice", site: "x", layout: "byType", imageCount: 0, videoCount: 1, totalBytes: 500 }],
      files: [
        { id: "alice/Video/3_1.mp4", account: "alice", folder: "Video", filename: "3_1.mp4", kind: "video", size: 500, mtime: 1000, v: "1f4-3e8" },
      ],
    };
    const merged = mergePhoneFiles(videoListing, [file("Video/3_1.mp4", { seconds: 11.4 })])!;
    expect(merged.files[0]?.duration).toBe(11.4);

    const learned = withDuration(videoListing, "alice/Video/3_1.mp4", "1f4-3e8", 9.26);
    expect(learned.files[0]?.duration).toBe(9.3);
    expect(withDuration(learned, "alice/Video/3_1.mp4", "1f4-3e8", 9.3)).toBe(learned);
  });
});

describe("where a file is read from", () => {
  it("uses the phone's own original without asking the PC", () => {
    const [data] = mergePhoneFiles(null, [file("Image/2_1.jpg")])!.files;
    expect(originalSource(session, data!)).toMatchObject({ uri: "file:///library/alice/Image/2_1.jpg", headers: {} });
    expect(thumbSources(session, data!, null, false)[0]!()).toEqual({ uri: "file:///thumbs/13.jpg" });
    expect(thumbSources(session, data!, null, true).map((make) => make().uri)[1]).toMatch(/^file:.*2_1\.jpg$/);
  });
});

describe("deleting", () => {
  const merged = () => mergePhoneFiles(listing, [file("Image/1_1.jpg"), file("Image/2_1.jpg")])!.files;

  it("deletes the phone's copies along with the PC's, and only those while the PC is away", () => {
    const plan = deletePlan(merged(), true);
    expect(plan.onPc.map((item) => item.filename)).toEqual(["1_1.jpg"]);
    expect(plan.onPhone.map((item) => item.filename)).toEqual(["1_1.jpg", "2_1.jpg"]);
    expect(deleteWords(plan, { reachesPc: true, later: false })).toMatch(/Recycle Bin.*One is only on this phone and can't be brought back/);

    const [both, only] = merged();
    expect(deletePlan([both!, only!], false).onPc).toEqual([]);
    expect(deleteWords(deletePlan([both!], false), { reachesPc: false, later: false })).toMatch(/Your PC keeps its own/);
    expect(deleteWords(deletePlan([only!], false), { reachesPc: false, later: false })).toMatch(/for good/);
    expect(deleteWords(plan, { reachesPc: true, later: true })).toMatch(/Recycle Bin on the PC as soon as it's back/);
  });
});
