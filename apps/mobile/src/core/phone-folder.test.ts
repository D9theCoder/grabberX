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
});
