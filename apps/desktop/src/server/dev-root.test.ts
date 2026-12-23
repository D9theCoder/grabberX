import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { devRoot } from "@/server/dev-root";

const repo = resolve(fileURLToPath(import.meta.url), "../../../../..");
const startedIn = (folder: string) => vi.spyOn(process, "cwd").mockReturnValue(folder);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("devRoot", () => {
  it("is the repo root wherever Next is started, the folder itself outside a workspace, and nothing in the packaged app", () => {
    startedIn(join(repo, "apps", "desktop"));
    expect(devRoot()).toBe(repo);

    startedIn(repo);
    expect(devRoot()).toBe(repo);

    const lone = mkdtempSync(join(tmpdir(), "grabberx-devroot-"));
    writeFileSync(join(lone, "package.json"), "{}");
    startedIn(lone);
    expect(devRoot()).toBe(lone);
    rmSync(lone, { recursive: true, force: true });

    vi.stubEnv("GATHER_PACKAGED", "1");
    expect(() => devRoot()).toThrow(/packaged/);
  });
});
