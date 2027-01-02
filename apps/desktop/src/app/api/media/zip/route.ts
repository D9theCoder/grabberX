import { stat } from "node:fs/promises";
import type { DriveFileEntry } from "@grabberx/shared/lib/drive";
import { getCachedOrFetchDriveFile } from "@/server/drive/cache";
import { findDriveFile } from "@/server/drive/catalog";
import { DriveIntegrityError, DriveKeyError } from "@/server/drive/crypto";
import { isDriveEnabled } from "@/server/drive/settings";
import { isAllowedOrigin } from "@/server/hosts";
import { MediaPathError, parseRelativePath, statMediaFile } from "@/server/media";
import { ZIP_MAX_BYTES, ZIP_MAX_FILES, zipStream } from "@/server/zip";
import type { ZipEntry } from "@/server/zip";

export const dynamic = "force-dynamic";

class TooBigError extends Error {}

function fail(error: string, status: number): Response {
  return new Response(error, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
}

/**
 * Several gallery files as one zip. The page posts a plain form (account, folder path, one `name` per file),
 * so the browser treats the answer as a download and streams it straight to disk. A name may itself be a path
 * inside that folder; the zip keeps those folders only where two files would otherwise share a name.
 */
export async function POST(request: Request): Promise<Response> {
  if (!isAllowedOrigin(request.headers.get("origin"))) return fail("That request didn't come from this app.", 403);
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return fail("That request didn't list any files.", 400);
  }
  const account = String(form.get("account") ?? "");
  const folder = String(form.get("path") ?? "");
  const names = [...new Set(form.getAll("name").map(String))];
  if (names.length === 0) return fail("Choose at least one file.", 400);
  if (names.length > ZIP_MAX_FILES) return fail("Too many files for one zip. Choose fewer.", 400);

  const entries: ZipEntry[] = [];
  const posted: string[] = [];
  const remotes: { at: number; remote: DriveFileEntry }[] = [];
  let total = 0;
  const fits = (size: number) => {
    if (total + size > ZIP_MAX_BYTES) throw new TooBigError();
  };
  let driveOn: boolean | null = null;
  try {
    for (const name of names) {
      const relative = folder === "" ? name : `${folder}/${name}`;
      try {
        const file = await statMediaFile(account, relative);
        fits(file.info.size);
        total += file.info.size;
        entries.push({ name: file.name, path: file.full, size: file.info.size, mtime: file.info.mtime });
        posted.push(name);
      } catch (error) {
        if (!(error instanceof MediaPathError) || error.status !== 404) throw error;
        if (driveOn === null) driveOn = await isDriveEnabled();
        if (!driveOn) throw error;
        const safeRel = parseRelativePath(relative).join("/");
        const remote = await findDriveFile(account, safeRel);
        if (!remote) throw error;
        fits(remote.size);
        total += remote.size;
        // Fetched once all are known to fit: gigabytes would come down for a zip that is then refused.
        remotes.push({ at: entries.length, remote });
        entries.push({ name: remote.name, path: "", size: remote.size, mtime: new Date(remote.mtimeMs) });
        posted.push(name);
      }
    }
    for (const { at, remote } of remotes) {
      const path = await getCachedOrFetchDriveFile(remote);
      const { size } = await stat(path);
      total -= remote.size;
      fits(size);
      total += size;
      entries[at] = { ...entries[at]!, path, size };
    }
  } catch (error) {
    if (error instanceof TooBigError) return fail("Those files are over 4 GB together. Choose fewer.", 413);
    if (error instanceof MediaPathError) return fail(error.message, error.status);
    if (error instanceof DriveKeyError) return fail(error.message, 403);
    if (error instanceof DriveIntegrityError) return fail(error.message, 502);
    return fail("Those files couldn't be read.", 500);
  }

  const shared = new Map<string, number>();
  for (const entry of entries) shared.set(entry.name.toLowerCase(), (shared.get(entry.name.toLowerCase()) ?? 0) + 1);
  const named = entries.map((entry, index) =>
    shared.get(entry.name.toLowerCase())! > 1 ? { ...entry, name: posted[index]! } : entry,
  );

  const label = `${account}${folder ? `-${folder.replaceAll("/", "-")}` : ""}-${entries.length}-files`.replace(/[^\w.-]/g, "_");
  return new Response(zipStream(named), {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${label}.zip"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
