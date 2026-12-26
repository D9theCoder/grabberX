// Downloads the pinned standalone gallery-dl.exe that the installer ships as a first-run seed.
// The exe is not committed (22 MB, replaced often). The app updates its own copy with `gallery-dl --update`,
// and an older copy is replaced by this one when grabberX updates (`seedGalleryDl`), so keep the pin current.
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { download, pinned, sha256 } from "./download.mjs";

const BUILD_TAG = "2026.12.26";
const ASSET = "gallery-dl_windows.exe";
const SHA256 = "2fae444f814f0353bcf0e1301df293e8ce3960e34329eabbdad5c86592dd3309";
const LICENSE_URL = "https://raw.githubusercontent.com/mikf/gallery-dl/master/LICENSE";

const root = process.cwd();
const outDir = join(root, "build", "gallery-dl");
const exePath = join(outDir, "gallery-dl.exe");

await mkdir(outDir, { recursive: true });

if (!existsSync(exePath) || sha256(await readFile(exePath)) !== SHA256) {
  const url = `https://github.com/gdl-org/builds/releases/download/${BUILD_TAG}/${ASSET}`;
  const exe = await pinned(url, process.env.GATHER_GALLERY_DL_SEED, SHA256, `gallery-dl.exe does not match the pinned SHA-256 for ${BUILD_TAG}.`);
  await writeFile(exePath, exe);
  console.log(`gallery-dl ${BUILD_TAG} saved to build/gallery-dl/gallery-dl.exe`);
} else {
  console.log("gallery-dl seed already present and verified");
}

const licensePath = join(outDir, "LICENSE-gallery-dl.txt");
if (!existsSync(licensePath)) {
  await writeFile(licensePath, await download(LICENSE_URL));
}
await copyFile(licensePath, join(outDir, "LICENSE.txt"));
