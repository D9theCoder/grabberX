import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getOfflineSettings, normalizeAccountRules, saveOfflineSettings } from "@/server/offline/settings";
import { gatherHome } from "@/server/store";
import { fileSandbox } from "@/test/kit";

fileSandbox();

describe("offline account rules", () => {
  it("keeps one rule per folder, drops the ones that say nothing and the ones that aren't valid", () => {
    expect(
      normalizeAccountRules({
        alice: { mode: "thumbs" },
        " ALICE ": { mode: "hidden" },
        bob: { mode: "inherit" },
        carol: { mode: "sideways" },
        "..": { mode: "copies" },
        dave: { quality: "compact" },
      }),
    ).toEqual({ alice: { mode: "thumbs" }, dave: { mode: "inherit", quality: "compact" } });
  });

  it("changes one account's rule without touching the others, and removes it on null", async () => {
    await saveOfflineSettings({ accountRules: { alice: { mode: "thumbs" }, bob: { mode: "hidden" } } });
    await saveOfflineSettings({ accountRule: { folder: "Alice", rule: { mode: "copies", quality: "original" } } });
    expect((await getOfflineSettings()).accountRules).toEqual({ bob: { mode: "hidden" }, Alice: { mode: "copies", quality: "original" } });
    await saveOfflineSettings({ accountRule: { folder: "bob", rule: null } });
    expect((await getOfflineSettings()).accountRules).toEqual({ Alice: { mode: "copies", quality: "original" } });
  });

  it("reads a version 2 file, and one bad rule drops only itself", async () => {
    await writeFile(
      join(gatherHome(), "offline.json"),
      JSON.stringify({ version: 2, enabled: true, quality: "compact", accountRules: { a: { mode: "thumbs" }, b: { mode: 7 } } }),
    );
    expect(await getOfflineSettings()).toMatchObject({ version: 3, enabled: true, quality: "compact", order: "newest", accountRules: { a: { mode: "thumbs" } } });
  });
});
