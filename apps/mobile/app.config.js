// The phone app takes its version from the PC app, which CI bumps for every release (ADR-22).
const { version } = require("../../package.json");

const [major, minor, patch] = version.split(".").map(Number);

// GRABBERX_VARIANT=beta builds grabberX Beta, an app of its own beside the normal one (ADR-28). The id is what Android
// tells them apart by, so it can never change; the name and icon are for the person.
const BETA = process.env.GRABBERX_VARIANT === "beta";

module.exports = ({ config }) => {
  const android = {
    ...config.android,
    // Android installs an update only over a lower number. 0.2.4 is 2004.
    versionCode: major * 1_000_000 + minor * 1_000 + patch,
  };
  if (!BETA) return { ...config, version, android };
  return {
    ...config,
    version,
    name: `${config.name} Beta`,
    icon: "./assets/icon-beta.png",
    android: {
      ...android,
      package: `${config.android.package}.beta`,
      adaptiveIcon: { foregroundImage: "./assets/icon-beta-foreground.png", backgroundColor: "#0071e3" },
    },
  };
};
