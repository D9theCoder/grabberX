const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

// The PC app's pure code, imported as "@/..." so both apps group and sort files the same way.
const shared = path.resolve(__dirname, "../src");
// Code both apps use. It is read from its folder, because this app has its own node_modules and no link to it.
const sharedPackage = path.resolve(__dirname, "../packages/shared/src");
const PACKAGE_PREFIX = "@grabberx/shared/";

const config = getDefaultConfig(__dirname);
// Only these folders: the repo root is also where a media library may sit.
config.watchFolders = [path.join(shared, "lib"), path.join(shared, "components", "gallery"), sharedPackage];
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName.startsWith("@/")) {
    return context.resolveRequest(context, path.join(shared, moduleName.slice(2)), platform);
  }
  if (moduleName.startsWith(PACKAGE_PREFIX)) {
    return context.resolveRequest(context, path.join(sharedPackage, moduleName.slice(PACKAGE_PREFIX.length)), platform);
  }
  // Packages that shared files import come from this app, never from the PC app's node_modules.
  const fromShared = [shared, sharedPackage].some((folder) => context.originModulePath.startsWith(folder + path.sep));
  if (fromShared && !moduleName.startsWith(".")) {
    return context.resolveRequest({ ...context, originModulePath: path.join(__dirname, "package.json") }, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
