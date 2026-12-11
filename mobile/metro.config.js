const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

// The PC app's pure code, imported as "@/..." so both apps group and sort files the same way.
const shared = path.resolve(__dirname, "../src");

const config = getDefaultConfig(__dirname);
// Only these two folders: the repo root is also where a media library may sit.
config.watchFolders = [path.join(shared, "lib"), path.join(shared, "components", "gallery")];
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName.startsWith("@/")) {
    return context.resolveRequest(context, path.join(shared, moduleName.slice(2)), platform);
  }
  // Packages that shared files import come from this app, never from the PC app's node_modules.
  if (context.originModulePath.startsWith(shared + path.sep) && !moduleName.startsWith(".")) {
    return context.resolveRequest({ ...context, originModulePath: path.join(__dirname, "package.json") }, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
