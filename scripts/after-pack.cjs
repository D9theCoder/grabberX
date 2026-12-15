// Packs Next's standalone server into resources\server.asar. This runs after packing, for both the unpacked folder and
// the installer. One archive instead of about 1,800 loose files is what keeps an update short: the installer unpacks,
// copies and deletes every file of both versions, and each small file costs far more than its size.
// sharp's native module and the libvips DLLs it loads stay outside, in server.asar.unpacked, because Windows loads
// them from disk.
const fs = require("node:fs");
const path = require("node:path");

exports.default = async function afterPack(context) {
  const standalone = path.join(context.packager.projectDir, "apps", "desktop", ".next", "standalone");
  if (!fs.existsSync(path.join(standalone, "boot.cjs")) || !fs.existsSync(path.join(standalone, "node_modules"))) {
    throw new Error(`${standalone} is not ready. Run \`npm run build:standalone\` first.`);
  }
  const archive = path.join(context.appOutDir, "resources", "server.asar");
  const { createPackageWithOptions } = await import("@electron/asar");
  await createPackageWithOptions(standalone, archive, { dot: true, unpack: "*.{node,dll}" });
  console.log(`  • packed the server  to=${path.relative(context.packager.projectDir, archive)}`);
};
