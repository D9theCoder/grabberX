import "server-only";
import { join } from "node:path";
import { z } from "zod";
import type { SealedSeed } from "@/server/drive/sealed";
import { serial } from "@/server/pool";
import { gatherHome, readJson, writeJson } from "@/server/store";

/** Google drops a resumable session one week after it opens. */
const SESSION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

const sessionsSchema = z.record(
  z.string(),
  z.object({
    uri: z.string().min(1),
    size: z.number(),
    mtimeMs: z.number(),
    ctimeMs: z.number().optional(),
    parentId: z.string(),
    startedAt: z.number(),
    /** For an encrypted upload: the salt and the sealed thumbnail it was opened with. */
    seed: z.object({ keyId: z.string(), salt: z.string(), thumbnail: z.string() }).optional(),
  }),
);

type UploadSessions = z.infer<typeof sessionsSchema>;

/** What must still match for a saved session to continue: the same bytes, going to the same folder. */
interface UploadTarget {
  size: number;
  mtimeMs: number;
  /** Moves with every write, also one that keeps the size and puts the old date back. */
  ctimeMs: number;
  parentId: string;
  /** The key the upload is encrypted with; absent for a plain one. */
  keyId?: string;
}

interface SavedUpload {
  uri: string;
  seed?: SealedSeed;
}

const sessionsFile = () => join(gatherHome(), "drive-uploads.json");

async function readSessions(): Promise<UploadSessions> {
  return sessionsSchema.safeParse(await readJson(sessionsFile())).data ?? {};
}

const writes = serial();

/** `change` returns false when there is nothing to save. */
function update(change: (sessions: UploadSessions) => boolean): Promise<void> {
  return writes(async () => {
    const sessions = await readSessions();
    if (change(sessions)) await writeJson(sessionsFile(), sessions);
  });
}

export async function findUploadSession(key: string, target: UploadTarget): Promise<SavedUpload | undefined> {
  const saved = (await writes(readSessions))[key];
  if (!saved || Date.now() - saved.startedAt >= SESSION_LIFETIME_MS) return undefined;
  const same =
    saved.size === target.size &&
    saved.mtimeMs === target.mtimeMs &&
    saved.ctimeMs === target.ctimeMs &&
    saved.parentId === target.parentId &&
    saved.seed?.keyId === target.keyId;
  if (!same) return undefined;
  if (!saved.seed) return { uri: saved.uri };
  const { salt, thumbnail } = saved.seed;
  return { uri: saved.uri, seed: { salt: Buffer.from(salt, "base64"), thumbnail: Buffer.from(thumbnail, "base64") } };
}

export function saveUploadSession(key: string, uri: string, target: UploadTarget, seed?: SealedSeed): Promise<void> {
  return update((sessions) => {
    const now = Date.now();
    for (const [other, session] of Object.entries(sessions)) {
      if (now - session.startedAt >= SESSION_LIFETIME_MS) delete sessions[other];
    }
    const { size, mtimeMs, ctimeMs, parentId, keyId } = target;
    sessions[key] = {
      uri,
      size,
      mtimeMs,
      ctimeMs,
      parentId,
      startedAt: now,
      ...(keyId && seed ? { seed: { keyId, salt: seed.salt.toString("base64"), thumbnail: seed.thumbnail.toString("base64") } } : {}),
    };
    return true;
  });
}

export function forgetUploadSession(key: string): Promise<void> {
  return update((sessions) => key in sessions && delete sessions[key]);
}
