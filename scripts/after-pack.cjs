// electron-builder never copies a node_modules folder through extraResources, and the standalone Next
// server needs its own. This runs after packing, for both the unpacked folder and the installer.
const fs = require("node:fs");
const path = require("node:path");

exports.default = async function afterPack(context) {
  const standalone = path.join(context.packager.projectDir, "apps", "desktop", ".next", "standalone");
  const server = path.join(context.appOutDir, "resources", "server");
  // npm puts packages at the top of the workspace, and beside the app when a version there is already taken.
  const top = "node_modules";
  const own = path.join("apps", "desktop", "node_modules");
  if (!fs.existsSync(path.join(standalone, top))) {
    throw new Error(`${path.join(standalone, top)} is missing. Run \`npm run build:standalone\` first.`);
  }
  for (const folder of [top, own]) {
    if (!fs.existsSync(path.join(standalone, folder))) continue;
    // dereference: a Windows build can leave junctions here, which break once the folder is moved.
    fs.cpSync(path.join(standalone, folder), path.join(server, folder), { recursive: true, dereference: true });
    console.log(`  • copied the server's node_modules  to=${path.relative(context.packager.projectDir, path.join(server, folder))}`);
  }
};
