// Preloaded into one throwaway server run at build time: notes which of its own files the server reads, for
// server-boot.cjs to read ahead.
const fs = require("node:fs");
const path = require("node:path");

const root = process.cwd();
const seen = new Set();
const note = (file) => {
  if (typeof file === "string" && file.startsWith(root)) seen.add(path.relative(root, file));
};

for (const [target, name] of [
  [fs, "readFileSync"],
  [fs, "readFile"],
  [fs.promises, "readFile"],
]) {
  const original = target[name];
  target[name] = function (file, ...rest) {
    note(file);
    return original.call(this, file, ...rest);
  };
}

process.on("message", () => {
  for (const file of Object.keys(require.cache)) note(file);
  process.send([...seen], () => process.exit(0));
});
