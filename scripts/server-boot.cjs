// The packaged server's entry (copied to the top of Next's standalone output as boot.cjs). The packaged app keeps that
// whole output in one archive, resources\server.asar (scripts/after-pack.cjs). Next's server.js changes into its own
// folder, which no process can do inside an archive; nothing needs it to, because Next is handed its folder and
// grabberX's own paths come from the GATHER_* variables.
const chdir = process.chdir.bind(process);
process.chdir = (directory) => {
  if (!/\.asar([\\/]|$)/i.test(directory)) chdir(directory);
};

try {
  require("./apps/desktop/server.js");
} finally {
  process.chdir = chdir;
}
