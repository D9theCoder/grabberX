/** What the phone's player is asked to smooth with, for any settings and any build. */
import { vi } from "vitest";
import { ENGINES, interpolationSettingsSchema } from "@grabberx/shared/lib/interpolation";
import { RIFE_DETAILS } from "@grabberx/shared/lib/rife";
import { fc, holds } from "@grabberx/shared/testing/property";

const build = { rife: true, shaders: null as string | null };

vi.mock("../../modules/smooth-motion", () => ({ attachSmooth: () => {}, screenFps: () => 120, hasRife: () => build.rife }));
vi.mock("./lsfg", () => ({ lsfgShaders: () => build.shaders }));
vi.mock("./storage", () => ({ readDocNow: (_name: string, parse: (text: string | null) => unknown) => parse(null), writeDocNow: () => {} }));

holds(
  "the engine chosen draws the frames wherever this phone can run it, open-svpflow does everywhere else, and a copy is named after the one that did",
  [fc.constantFrom(...ENGINES), fc.boolean(), fc.option(fc.constant("/doc/lsfg/a.bin")), fc.constantFrom(null, ...RIFE_DETAILS)],
  async (engine, rife, shaders, rifeDetail) => {
    Object.assign(build, { rife, shaders });
    const { exportOptions, phoneMadeWith, setSmooth } = await import("./smooth");
    setSmooth({ settings: interpolationSettingsSchema.parse({ engine, rifeDetail }) });
    const options = exportOptions()!;
    const runs = engine === "rife4" && rife ? "rife4" : engine === "lsfg" && shaders ? "lsfg" : "svpflow";
    const named = runs === "rife4" ? /^RIFE,/ : runs === "lsfg" ? /^LSFG 3\.1,/ : /^\d+ · /;
    return (options.engine ?? "svpflow") === runs && (runs !== "rife4" || options.rifeDetail === (rifeDetail ?? 0)) && (runs === "svpflow") === (options.smoothOpt !== "{}") && options.target === 60 && options.maxShort === 1080 && named.test(phoneMadeWith());
  },
);
