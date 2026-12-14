// The phone app takes its version from the PC app, which CI bumps for every release (ADR-22).
const { version } = require("../../package.json");

const [major, minor, patch] = version.split(".").map(Number);

module.exports = ({ config }) => ({
  ...config,
  version,
  // Android installs an update only over a lower number. 0.2.4 is 2004.
  android: { ...config.android, versionCode: major * 1_000_000 + minor * 1_000 + patch },
});
