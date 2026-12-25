import { describe } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { interpolationSettingsSchema, lsfgQuality } from "./interpolation";
import { bundleName, bundleVersion, LSFG_LABELS, LSFG_VERSIONS, replacedBundles } from "./lsfg";
import { madeWith } from "./smooth-cache";

const version = fc.constantFrom(...LSFG_VERSIONS);
const id = fc.stringMatching(/^[0-9a-f]{16}$/);
const flowScale = fc.option(fc.constantFrom(0.25, 0.5, 0.75, 1), { nil: null });
const performance = fc.option(fc.boolean(), { nil: null });

describe("the shaders of two versions of LSFG", () => {
  const other = fc.constantFrom("making-a1b2", "notes.txt", "4.bin", "bundle", "5-0123456789abcdef.bin");
  const held = fc.array(fc.oneof(fc.tuple(version, id).map(([of, name]) => bundleName(of, name)), id.map((name) => `4-${name}.part`), other), { maxLength: 8 });

  holds("a new file takes the place of its own version's and leaves the other version's and everything else", [held, version, id], (names, of, fresh) => {
    const files = new Set([...names, bundleName(of, fresh)]);
    const gone = new Set(replacedBundles([...files], of, fresh));
    const left = [...files].filter((name) => !gone.has(name));
    return left.filter((name) => bundleVersion(name) === of).join() === bundleName(of, fresh) && [...files].filter((name) => bundleVersion(name) !== of).every((name) => left.includes(name));
  }, { runs: 300 });

  holds("3.1's file is named as before there was another version, and no two share a name", [id, id], (a, b) =>
    bundleName("3.1", a) === `${a}.bin` && bundleName("4", b) !== bundleName("3.1", a) && bundleVersion(bundleName("3.1", a)) === "3.1" && bundleVersion(bundleName("4", b)) === "4");
});

describe("choosing a version of LSFG", () => {
  const before = { engine: "lsfg", lsfgDll: "D:\\Lossless.dll", target: "120", size: "full" };

  holds("settings from before LSFG 4 stay with 3.1 and lose nothing, and a version nobody knows reads as 3.1", [flowScale, performance, fc.oneof(fc.anything(), fc.constantFrom("5", 4, "3.1 "))], (lsfgFlowScale, lsfgPerformance, unknown) => {
    const saved = { ...before, lsfgFlowScale, lsfgPerformance };
    const read = interpolationSettingsSchema.parse(saved);
    const odd = interpolationSettingsSchema.parse({ ...saved, lsfgVersion: unknown === "4" ? "5" : unknown });
    return Object.entries(saved).every(([key, value]) => read[key as keyof typeof read] === value) && read.lsfgVersion === "3.1" && JSON.stringify(odd) === JSON.stringify(read);
  });

  holds("LSFG 4 never runs in performance mode, and what was set for 3.1 is still there on the way back", [flowScale, performance, fc.constantFrom("pc", "phone")], (lsfgFlowScale, lsfgPerformance, device) => {
    const old = interpolationSettingsSchema.parse({ ...before, lsfgFlowScale, lsfgPerformance });
    const four = interpolationSettingsSchema.parse({ ...old, lsfgVersion: "4" });
    const back = interpolationSettingsSchema.parse({ ...four, lsfgVersion: "3.1" });
    const quality = lsfgQuality(four, device);
    return !quality.performance && quality.flowScale >= 0.25 && (lsfgFlowScale === null || quality.flowScale === lsfgFlowScale) && JSON.stringify(lsfgQuality(back, device)) === JSON.stringify(lsfgQuality(old, device));
  });

  holds("a saved video says which version made it", [version, flowScale, performance, fc.integer({ min: 24, max: 600 })], (lsfgVersion, lsfgFlowScale, lsfgPerformance, fps) => {
    const made = madeWith(interpolationSettingsSchema.parse({ ...before, lsfgVersion, lsfgFlowScale, lsfgPerformance }), fps);
    return made.startsWith(`${LSFG_LABELS[lsfgVersion]} `) && (lsfgVersion === "3.1" || !made.includes("performance"));
  });
});
