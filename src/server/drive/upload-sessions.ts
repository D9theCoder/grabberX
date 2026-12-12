import "server-only";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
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
  }),
);

type UploadSessions = z.infer<typeof sessionsSchema>;

/** What must still match for a saved session to continue: the same bytes, going to the same folder. */
export interface UploadTarget {
  size: number;
  mtimeMs: number;
  parentId: string;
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

export async function findUploadSession(key: string, target: UploadTarget): Promise<string | undefined> {
  const saved = (await readSessions())[key];
  if (!saved || Date.now() - saved.startedAt >= SESSION_LIFETIME_MS) return undefined;
  const same = saved.size === target.size && saved.mtimeMs === target.mtimeMs && saved.parentId === target.parentId;
  return same ? saved.uri : undefined;
}

export async function saveUploadSession(key: string, uri: string, target: UploadTarget): Promise<void> {
  const sessions = await readSessions();
  const now = Date.now();
  for (const [other, session] of Object.entries(sessions)) {
    if (now - session.startedAt >= SESSION_LIFETIME_MS) delete sessions[other];
  }
  sessions[key] = { uri, ...target, startedAt: now };
  await writeSessions(sessions);
}

export async function forgetUploadSession(key: string): Promise<void> {
  const sessions = await readSessions();
  if (!(key in sessions)) return;
  delete sessions[key];
  await writeSessions(sessions);
}
