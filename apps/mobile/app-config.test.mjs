import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { expo } = require("./app.json");

function configOf(variant) {
  vi.stubEnv("GRABBERX_VARIANT", variant);
  delete require.cache[require.resolve("./app.config.js")];
  return require("./app.config.js")({ config: expo });
}

afterEach(() => vi.unstubAllEnvs());

describe("the phone app's two variants", () => {
  // Phones update the app they have only while its id stays the same.
  it("keeps the ids that installed phones have", () => {
    expect(configOf("").android.package).toBe("com.grabberx.mobile");
    expect(configOf("beta").android.package).toBe("com.grabberx.mobile.beta");
  });

  // The tools erase the test app's data, on a phone that also holds the person's own app.
  it("gives the test app an id of its own", () => {
    expect(configOf("test").android.package).toBe("com.grabberx.mobile.test");
    expect(configOf("test").name).toBe("grabberX Test");
  });

  it("tells the two apart by name and icon, and gives both one version", () => {
    const [normal, beta] = [configOf(""), configOf("beta")];
    expect([normal.name, beta.name]).toEqual(["grabberX", "grabberX Beta"]);
    expect(beta.icon).not.toBe(normal.icon);
    expect(beta.android.adaptiveIcon).not.toEqual(normal.android.adaptiveIcon);
    expect([beta.version, beta.android.versionCode]).toEqual([normal.version, normal.android.versionCode]);
  });

  it("keeps everything else the same", () => {
    const [normal, beta] = [configOf(""), configOf("beta")];
    expect(beta.plugins).toEqual(normal.plugins);
    expect(beta.scheme).toBe(normal.scheme);
    expect(beta.android.intentFilters).toEqual(normal.android.intentFilters);
  });
});
