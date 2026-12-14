import "server-only";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { SealedSeed } from "@/server/drive/sealed";
import { gatherHome, writeAtomic } from "@/server/store";

/** Google drops a resumable session one week after it opens. */
const SESSION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

const sessionsSchema = z.record(
  z.string(),
  z.object({
    uri: z.string().min(1),
    size: z.number(),
    mtimeMs: z.number(),
    parentId: z.string(),
    startedAt: z.number(),
    /** For an encrypted upload: the salt and the sealed thumbnail it was opened with. */
    seed: z.object({ keyId: z.string(), salt: z.string(), thumbnail: z.string() }).optional(),
  }),
);

type UploadSessions = z.infer<typeof sessionsSchema>;

/** What must still match for a saved session to continue: the same bytes, going to the same folder. */
export interface UploadTarget {
  size: number;
  mtimeMs: number;
  parentId: string;
  /** The key the upload is encrypted with; absent for a plain one. */
  keyId?: string;
}

export interface SavedUpload {
  uri: string;
  seed?: SealedSeed;
}

function sessionsFile(): string {
  return join(gatherHome(), "drive-uploads.json");
}

async function readSessions(): Promise<UploadSessions> {
  try {
    const parsed = sessionsSchema.safeParse(JSON.parse(await readFile(sessionsFile(), "utf8")));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

async function writeSessions(sessions: UploadSessions): Promise<void> {
  await mkdir(gatherHome(), { recursive: true });
  await writeAtomic(sessionsFile(), `${JSON.stringify(sessions, null, 2)}\n`);
}

export async function findUploadSession(key: string, target: UploadTarget): Promise<SavedUpload | undefined> {
  const saved = (await readSessions())[key];
  if (!saved || Date.now() - saved.startedAt >= SESSION_LIFETIME_MS) return undefined;
  const same =
    saved.size === target.size &&
    saved.mtimeMs === target.mtimeMs &&
    saved.parentId === target.parentId &&
    saved.seed?.keyId === target.keyId;
  if (!same) return undefined;
  if (!saved.seed) return { uri: saved.uri };
  const { salt, thumbnail } = saved.seed;
  return { uri: saved.uri, seed: { salt: Buffer.from(salt, "base64"), thumbnail: Buffer.from(thumbnail, "base64") } };
}

export async function saveUploadSession(key: string, uri: string, target: UploadTarget, seed?: SealedSeed): Promise<void> {
  const sessions = await readSessions();
  const now = Date.now();
  for (const [other, session] of Object.entries(sessions)) {
    if (now - session.startedAt >= SESSION_LIFETIME_MS) delete sessions[other];
  }
  const { size, mtimeMs, parentId, keyId } = target;
  sessions[key] = {
    uri,
    size,
    mtimeMs,
    parentId,
    startedAt: now,
    ...(keyId && seed
      ? { seed: { keyId, salt: seed.salt.toString("base64"), thumbnail: seed.thumbnail.toString("base64") } }
      : {}),
  };
  await writeSessions(sessions);
}

export async function forgetUploadSession(key: string): Promise<void> {
  const sessions = await readSessions();
  if (!(key in sessions)) return;
  delete sessions[key];
  await writeSessions(sessions);
}
