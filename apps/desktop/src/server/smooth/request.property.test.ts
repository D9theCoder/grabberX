// @vitest-environment node
import { createHash } from "node:crypto";
import { vi } from "vitest";
import { interpolationSettingsSchema } from "@grabberx/shared/lib/interpolation";
import { LSFG_VERSIONS } from "@grabberx/shared/lib/lsfg";
import { RIFE_DETAILS, RIFE_MODEL } from "@grabberx/shared/lib/rife";
import { fc, holds } from "@grabberx/shared/testing/property";
import { bundleId } from "@/server/smooth/lsfg";
import { baseOf } from "@/server/smooth/request";

vi.mock("server-only", () => ({}));

const side = fc.integer({ min: 64, max: 4096 });
const video = fc.record({ account: fc.string({ minLength: 1, maxLength: 20 }), path: fc.string({ minLength: 1, maxLength: 40 }), version: fc.stringMatching(/^[0-9a-f]{8}$/), width: side, height: side });
const flowScale = fc.constantFrom(0.25, 0.5, 0.75, 1);
type Video = { account: string; path: string; version: string; width: number; height: number };

const keyOf = ({ account, path, version, width, height }: Video, settings: object) => {
  const rate = { num: 30, den: 1 };
  return baseOf(account, path, version, { width, height, source: rate, output: { num: 60, den: 1 } }, interpolationSettingsSchema.parse({ engine: "lsfg", lsfgDll: "Z:\\no\\Lossless.dll", ...settings }));
};

// Written out as it was in 1.2.24, on purpose: this is what the names of the copies people have are made of.
const keyBeforeVersions = ({ account, path, version, width, height }: Video, flow: number, performance: boolean) =>
  createHash("sha1").update(JSON.stringify([1, account, path, version, width, height, "lsfg", ["none", { flowScale: flow, performance }]])).digest("hex");

holds("a copy made with LSFG 3.1 before there was a choice is still found, also by settings that name no version", [video, flowScale, fc.boolean(), fc.constantFrom({}, { lsfgVersion: "3.1" })], (of, lsfgFlowScale, lsfgPerformance, chosen) =>
  keyOf(of, { lsfgFlowScale, lsfgPerformance, ...chosen }) === keyBeforeVersions(of, lsfgFlowScale, lsfgPerformance));

const how = fc.record({ lsfgVersion: fc.constantFrom(...LSFG_VERSIONS), lsfgFlowScale: flowScale, lsfgPerformance: fc.boolean() });
holds("a video has one copy for each way LSFG draws it: never 3.1's for 4, nor a second for a setting 4 hasn't got", [video, how, how], (of, a, b) => {
  const drawn = ({ lsfgVersion, lsfgFlowScale, lsfgPerformance }: typeof a) => `${lsfgVersion} ${lsfgFlowScale} ${lsfgVersion === "3.1" && lsfgPerformance}`;
  return (keyOf(of, a) === keyOf(of, b)) === (drawn(a) === drawn(b));
}, { runs: 300 });

const detail = fc.constantFrom(null, ...RIFE_DETAILS);
holds("RIFE's copies are named after its network and the detail chosen, and no other engine's choices make a second one", [video, detail, how], (of, rifeDetail, others) => {
  const { account, path, version, width, height } = of;
  const named = createHash("sha1").update(JSON.stringify([1, account, path, version, width, height, "rife4", [RIFE_MODEL, rifeDetail]])).digest("hex");
  return keyOf(of, { ...others, engine: "rife4", rifeDetail }) === named && keyOf(of, others) === keyOf(of, { ...others, rifeDetail });
});

holds("a phone that holds LSFG 3.1's shaders is asked to fetch none again, and 4's have a name of their own", [fc.uint8Array({ maxLength: 64 })], (bytes) => {
  const dll = Buffer.from(bytes);
  const before = createHash("sha1").update("1\n").update(dll).digest("hex").slice(0, 16);
  return bundleId(dll, "3.1") === before && bundleId(dll, "4") !== before && /^[0-9a-f]{16}$/.test(bundleId(dll, "4"));
});
