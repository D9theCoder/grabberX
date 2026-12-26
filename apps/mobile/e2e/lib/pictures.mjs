// Makes what a run left in .artifacts quick to look at: sheets of small pictures with their names, and a README that says
// what came out.
import { readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

const sharp = createRequire(new URL("../../../desktop/package.json", import.meta.url))("sharp");

const COLUMNS = 6;
const ROWS = 2;
const CELL = 300;
const GAP = 16;
const LABEL = 30;

const picturesIn = async (folder) => (await readdir(folder)).filter((name) => /\.(png|jpg)$/.test(name) && !name.startsWith("sheet-")).sort();

/** A film laid out frame by frame is a sheet already. */
const isFilm = (name) => /-motion-[\w-]+\.(png|jpg)$/.test(name);

const escaped = (text) => text.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);

/** Sheets of at most twelve pictures, which an AI agent can still read when it shrinks them to its own limit. */
async function makeSheet(folder, names, file) {
  const first = await sharp(join(folder, names[0])).metadata();
  const tall = Math.round((CELL * first.height) / first.width);
  const columns = Math.min(COLUMNS, names.length);
  const rows = Math.ceil(names.length / columns);
  const width = columns * (CELL + GAP) + GAP;
  const height = rows * (tall + LABEL + GAP) + GAP;
  const layers = await Promise.all(
    names.map(async (name, i) => {
      const left = GAP + (i % columns) * (CELL + GAP);
      const top = GAP + Math.floor(i / columns) * (tall + LABEL + GAP);
      const label = `<svg xmlns="http://www.w3.org/2000/svg" width="${CELL}" height="${LABEL}"><text x="0" y="20" font-family="sans-serif" font-size="15" fill="#ffffff">${escaped(name.replace(/\.\w+$/, ""))}</text></svg>`;
      return [
        { input: Buffer.from(label), left, top },
        { input: await sharp(join(folder, name)).resize(CELL, tall, { fit: "fill" }).toBuffer(), left, top: top + LABEL },
      ];
    }),
  );
  await sharp({ create: { width, height, channels: 3, background: "#3a3a3f" } }).composite(layers.flat()).jpeg({ quality: 88, chromaSubsampling: "4:4:4" }).toFile(join(folder, file));
  return file;
}

/** One look and theme to a sheet, where the names say it; everything else in the order it was taken. */
export async function makeSheets(folder) {
  const names = (await picturesIn(folder)).filter((name) => !isFilm(name));
  const groups = new Map();
  for (const name of names) {
    const group = /^(classic|glass|liquid|material)-(light|dark)-/.exec(name);
    const key = name.startsWith("failed-") ? "failed" : group ? `${group[1]}-${group[2]}` : "tests";
    groups.set(key, [...(groups.get(key) ?? []), name]);
  }
  const sheets = [];
  for (const [key, all] of groups) {
    const size = COLUMNS * ROWS;
    for (let i = 0; i < all.length; i += size) sheets.push(await makeSheet(folder, all.slice(i, i + size), `sheet-${key}${all.length > size ? `-${i / size + 1}` : ""}.jpg`));
  }
  return sheets;
}

/** The report of a run in words: what failed, what needed a second try, and which pictures there are. */
export async function writeReadme(folder, { asked, source, sheets }) {
  const report = JSON.parse(await readFile(join(folder, "report.json"), "utf8").catch(() => "null"));
  const names = await picturesIn(folder);
  const failed = report?.results.filter((r) => r.result === "FAIL") ?? [];
  const again = report?.results.filter((r) => r.result === "PASS" && r.detail.startsWith("On another try")) ?? [];
  const skipped = report?.results.filter((r) => r.result === "SKIP") ?? [];
  const lines = [
    "# Pictures of the phone app",
    "",
    `- Asked for: ${asked || "everything"}`,
    ...(source ? [`- Of commit: ${source}`] : []),
    `- Result: ${report === null ? "it stopped before the app was open, see the .txt files" : report.error ? "some of it stopped early" : failed.length > 0 ? `${failed.length} of ${report.results.length} parts failed` : `all ${report.results.length - skipped.length} parts worked${skipped.length > 0 ? `, ${skipped.length} left out` : ""}`}`,
    ...(report?.error ? [`- Error: ${report.error}`] : []),
    ...(failed.length > 0 ? ["", "## Failed", "", ...failed.map((r) => `- ${r.test}: ${r.detail}`)] : []),
    ...(again.length > 0 ? ["", "## Worked only on another try", "", ...again.map((r) => `- ${r.test}: ${r.detail}`)] : []),
    ...(skipped.length > 0 ? ["", "## Left out", "", ...skipped.map((r) => `- ${r.test}: ${r.detail}`)] : []),
    ...(sheets.length > 0 ? ["", "## Sheets", "", ...sheets.map((name) => `![${name}](${name})`)] : []),
    ...(names.length > 0 ? ["", "## Pictures", "", ...names.map((name) => `- [${name}](${name})`)] : []),
    "",
  ];
  await writeFile(join(folder, "README.md"), lines.join("\n"));
}
