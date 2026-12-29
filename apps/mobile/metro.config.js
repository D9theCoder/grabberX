const { join } = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

// Expo watches what the workspace needs: each app, packages/shared and the root node_modules. Never add the repo root
// to watchFolders, because a media library of many gigabytes can sit there.
const config = getDefaultConfig(__dirname);

/** The router's own files that take a covered screen out of Android's view tree. `kept-screens.tsx` says why ours are used instead. */
const SCREENS = [
  { from: /[\\/]expo-router[\\/]\w+[\\/]react-navigation[\\/]bottom-tabs[\\/]views[\\/]BottomTabView\.\w+$/, name: "./ScreenFallback" },
  { from: /[\\/]expo-router[\\/]\w+[\\/]react-navigation[\\/]stack[\\/]views[\\/]Stack[\\/]CardStack\.\w+$/, name: "../Screens" },
];

const { resolveRequest } = config.resolver;
config.resolver.resolveRequest = (context, name, platform) => {
  if (SCREENS.some((file) => file.name === name && file.from.test(context.originModulePath))) {
    return { type: "sourceFile", filePath: join(__dirname, "src/ui/kept-screens.tsx") };
  }
  return (resolveRequest ?? context.resolveRequest)(context, name, platform);
};

module.exports = config;
