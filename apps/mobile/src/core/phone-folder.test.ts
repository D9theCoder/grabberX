import { describe, expect, it } from "vitest";
import { DEFAULT_ADVANCED } from "@grabberx/shared/lib/spec";
import type { JobSpec, SiteId } from "@grabberx/shared/lib/spec";
import { inKnownFolder } from "./phone-folder";
import type { PhoneFolders } from "./phone-folder";

const spec = (site: SiteId, account: string, over: Partial<JobSpec> = {}): JobSpec => ({
  site,
  account,
  media: "all",
  layout: { kind: "byType" },
  advanced: DEFAULT_ADVANCED,
  simulate: false,
  ...over,
});
const none: PhoneFolders = { accounts: [], files: [], jobs: [] };
const onPc = (folder: string, of: JobSpec | null) => ({ folder, stamp: "1", paused: false, spec: of });

describe("inKnownFolder", () => {
  it("uses the folder and layout an account has on the PC, or on this phone away from it", () => {
    const accounts = [onPc("Alice", spec("x", "alice", { layout: { kind: "flat" } }))];
    expect(inKnownFolder(spec("x", "alice"), { ...none, accounts })).toMatchObject({ folder: "Alice", layout: { kind: "flat" } });
    expect(inKnownFolder(spec("x", "bob"), { ...none, accounts })).toEqual(spec("x", "bob"));

    const files = [{ folder: "alice", site: "instagram" }];
    expect(inKnownFolder(spec("x", "alice"), { ...none, files }).folder).toBe("alice_x");
    const jobs = [{ folder: "alice", spec: spec("instagram", "alice") }];
    expect(inKnownFolder(spec("x", "alice"), { ...none, jobs }).folder).toBe("alice_x");
    // The PC has the folder but couldn't say whose it is.
    expect(inKnownFolder(spec("x", "alice"), { accounts: [onPc("alice", null)], files, jobs: [] }).folder).toBe("alice_x");
    expect(inKnownFolder(spec("instagram", "alice"), { ...none, files, jobs })).toMatchObject({ site: "instagram", account: "alice" });
  });

  it("keeps two sites' accounts and posts of one name in folders of their own, and finds them again", () => {
    {
      const accounts = [onPc("alice", spec("instagram", "alice"))];
      expect(inKnownFolder(spec("x", "alice"), { ...none, accounts }).folder).toBe("alice_x");
      const both = [...accounts, onPc("Alice_x", spec("x", "alice", { folder: "Alice_x" }))];
      expect(inKnownFolder(spec("x", "alice"), { ...none, accounts: both }).folder).toBe("Alice_x");
      expect(() => inKnownFolder(spec("x", "other", { folder: "alice" }), { ...none, accounts })).toThrow(/already holds Instagram/);
    }

    {
      const accounts = [onPc("alice", spec("x", "alice"))];
      const link = (folder: string) => spec("url", "https://www.instagram.com/alice/p/abc/", { folder });
      expect(inKnownFolder(link("alice"), { ...none, accounts }).folder).toBe("alice_instagram");
      const other = [onPc("pick", spec("x", "pick"))];
      expect(inKnownFolder(link("pick"), { ...none, accounts: other }).folder).toBe("pick");
    }
  });

  it("keeps a TikTok account from when it was a link in the folder it has, and gives a new one its plain username", () => {
    const old = "tiktok.com__olga";
    const video = spec("url", "https://www.tiktok.com/@olga/video/7300000000000000001", { folder: "olga" });
    // As the PC says it, as a file on this phone was noted down, and as a run of this phone.
    for (const folders of [
      { ...none, accounts: [onPc(old, spec("tiktok", "olga", { folder: old }))] },
      { ...none, files: [{ folder: old, site: "www.tiktok.com" }] },
      { ...none, jobs: [{ folder: old, spec: spec("tiktok", "olga", { folder: old }) }] },
    ]) {
      expect(inKnownFolder(spec("tiktok", "olga"), folders).folder).toBe(old);
      expect(inKnownFolder(video, folders).folder).toBe(old);
      expect(inKnownFolder(spec("tiktok", "olga", { folder: "mine" }), folders).folder).toBe("mine");
    }
    const shared = "m.tiktok.com__olga";
    expect(inKnownFolder(spec("tiktok", "olga"), { ...none, accounts: [onPc(shared, spec("tiktok", "olga", { folder: shared }))] }).folder).toBe(shared);
    expect(inKnownFolder(spec("tiktok", "olga"), none).folder).toBeUndefined();
    expect(inKnownFolder(spec("tiktok", "olga"), { ...none, accounts: [onPc("olga", spec("instagram", "olga"))] }).folder).toBe("olga_tiktok");
  });

  it("finds an account's album by whose it is, and keeps one called so once apart from who is called so now", () => {
    const accounts = [onPc("mia", spec("instagram", "mia.new", { accountId: "77", folder: "mia" }))];
    expect(inKnownFolder(spec("instagram", "Mia.New"), { ...none, accounts })).toMatchObject({ folder: "mia", accountId: "77" });
    expect(inKnownFolder(spec("url", "https://www.instagram.com/stories/mia.new/3400000000000000009/"), { ...none, accounts }).folder).toBe("mia");
    expect(inKnownFolder(spec("instagram", "mia"), { ...none, accounts })).toMatchObject({ folder: "mia_instagram" });
    expect(inKnownFolder(spec("instagram", "mia"), { ...none, accounts }).accountId).toBeUndefined();
    const jobs = [{ folder: "leo", spec: spec("x", "leo") }, { folder: "leo", spec: spec("x", "leo", { accountId: "5" }) }];
    expect(inKnownFolder(spec("x", "leo"), { ...none, jobs })).toMatchObject({ accountId: "5" });
  });
});
