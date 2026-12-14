const { getDefaultConfig } = require("expo/metro-config");

// Expo watches what the workspace needs: this app, packages/shared and the root node_modules. Never add the repo root
// to watchFolders, because a media library of many gigabytes can sit there.
module.exports = getDefaultConfig(__dirname);
