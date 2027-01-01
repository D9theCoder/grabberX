import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";

const require = createRequire(import.meta.url);
const { nextUpdateState, updateConfigFile } = require("../../../../electron/lib.cjs");

describe("updates of the app", () => {
  holds("find the releases in every build, whether or not it carries the file that names them", [fc.boolean(), fc.nat(3)], (carries, starts) => {
    const folder = mkdtempSync(join(tmpdir(), "gather-updates-"));
    const [resources, home] = [join(folder, "resources"), join(folder, "home")];
    try {
      mkdirSync(resources);
      if (carries) writeFileSync(join(resources, "app-update.yml"), "provider: github\n");
      for (let start = 0; start <= starts; start++) {
        const file = updateConfigFile(resources, home);
        if (carries) expect(file).toBeNull();
        else expect(readFileSync(file, "utf8")).toMatch(/^provider: github\nowner: \w+\nrepo: \w+\nupdaterCacheDirName: grabberx-updater\n$/);
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  const problem = fc.constantFrom(
    "ENOENT: no such file or directory, open 'C:\\Programs\\Gather\\resources\\app-update.yml'",
    "net::ERR_INTERNET_DISCONNECTED",
    "net::ERR_NAME_NOT_RESOLVED",
    "net::ERR_CONNECTION_RESET",
    'HttpError: 504 "method: GET url: https://github.com"\nheaders: {}',
  );
  holds("that couldn't be checked say what to do, without a path or a code", [problem], (message) => {
    const { state, message: said } = nextUpdateState({ state: "checking" }, "error", new Error(message));
    expect(state).toBe("error");
    expect(said).toMatch(/(again|GitHub)/);
    expect(said).not.toMatch(/ERR_|ENOENT|\\|\d{3}/);
  });
});
