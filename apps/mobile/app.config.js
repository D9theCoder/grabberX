// The phone app takes its version from the PC app, which CI bumps for every release (ADR-22).
const { version } = require("../../package.json");

const [major, minor, patch] = version.split(".").map(Number);

// GRABBERX_VARIANT=beta builds grabberX Beta, an app of its own beside the normal one (ADR-28). The id is what Android
// tells them apart by, so it can never change; the name and icon are for the person.
const BETA = process.env.GRABBERX_VARIANT === "beta";
// GRABBERX_VARIANT=test is a third one that never leaves this PC: it lies beside the person's own app on their phone and only ever
// sees a made-up library (e2e/phone.mjs).
const TEST = process.env.GRABBERX_VARIANT === "test";

module.exports = ({ config }) => {
  const android = {
    ...config.android,
    // Android installs an update only over a lower number. 0.2.4 is 2004.
    versionCode: major * 1_000_000 + minor * 1_000 + patch,
  };
  if (!BETA && !TEST) return { ...config, version, android };
  return {
    ...config,
    version,
    name: `${config.name} ${TEST ? "Test" : "Beta"}`,
    icon: "./assets/icon-beta.png",
    android: {
      ...android,
      package: `${config.android.package}.${TEST ? "test" : "beta"}`,
      adaptiveIcon: { foregroundImage: "./assets/icon-beta-foreground.png", backgroundColor: "#0071e3" },
    },
  };
};
