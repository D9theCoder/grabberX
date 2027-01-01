import "server-only";
import { join } from "node:path";
import { z } from "zod";
import type { DriveKeyStatus } from "@grabberx/shared/lib/drive";
import { driveKeyOf, newDriveKey, parseRecoveryCode, recoveryCodeOf } from "@/server/drive/crypto";
import type { DriveKey } from "@/server/drive/crypto";
import { readText } from "@/server/fs-retry";
import { serial } from "@/server/pool";
import { gatherHome, writeJson } from "@/server/store";

/*
 * The encryption keys, in `GATHER_HOME/drive-key.json` and nowhere else: they are never uploaded. A key is only ever
 * added. Replacing or rewriting a damaged file could destroy the one thing that opens the files on Drive, so a file
 * that can't be read is left exactly as it is.
 */

const DAMAGED = "The file with your encryption keys (drive-key.json) is damaged, so grabberX can't use them.";
export const WRONG_RECOVERY_KEY = "That recovery key isn't right. Check it and try again.";

const storedSchema = z.object({
  version: z.literal(1),
  /** The id of the key new uploads use. */
  active: z.string(),
  keys: z.array(z.object({ id: z.string(), secret: z.string(), createdAt: z.string(), saved: z.boolean() })),
});

type Stored = z.infer<typeof storedSchema>;

export interface DriveKeyring {
  /** Encrypts new uploads. Null until a key is made or entered. */
  active: DriveKey | null;
  find(id: string): DriveKey | null;
  /** The user has a copy of the active key outside this PC. */
  saved: boolean;
  damaged: boolean;
}

const keyFile = () => join(gatherHome(), "drive-key.json");

function keyFrom(stored: Stored["keys"][number]): DriveKey | null {
  const secret = Buffer.from(stored.secret, "base64");
  if (secret.length !== 32) return null;
  const key = driveKeyOf(secret);
  return key.id === stored.id ? key : null;
}

/** The saved file, null when there is none yet, or "damaged". */
async function readStored(): Promise<Stored | "damaged" | null> {
  let raw: string;
  try {
    raw = await readText(keyFile());
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : "damaged";
  }
  try {
    const parsed = storedSchema.parse(JSON.parse(raw));
    const intact = parsed.keys.every((entry) => keyFrom(entry)) && parsed.keys.some((entry) => entry.id === parsed.active);
    return intact ? parsed : "damaged";
  } catch {
    return "damaged";
  }
}

export async function loadDriveKeyring(): Promise<DriveKeyring> {
  const stored = await readStored();
  if (stored === null || stored === "damaged") {
    return { active: null, find: () => null, saved: false, damaged: stored === "damaged" };
  }
  const keys = new Map(stored.keys.map((entry) => [entry.id, keyFrom(entry)!]));
  return {
    active: keys.get(stored.active) ?? null,
    find: (id) => keys.get(id) ?? null,
    saved: stored.keys.find((entry) => entry.id === stored.active)?.saved ?? false,
    damaged: false,
  };
}

export class DriveKeysDamagedError extends Error {
  constructor() {
    super(DAMAGED);
  }
}

/**
 * Every key, for a phone allowed to read Drive without this PC (`phone-access.ts`, its only caller). Throws when the
 * file is damaged: "no keys" would replace the good ones the phone may still hold.
 */
export async function exportDriveKeys(): Promise<Array<{ id: string; secret: string }>> {
  const stored = await readStored();
  if (stored === "damaged") throw new DriveKeysDamagedError();
  return stored?.keys.map(({ id, secret }) => ({ id, secret })) ?? [];
}

export async function getDriveKeyStatus(): Promise<DriveKeyStatus> {
  const ring = await loadDriveKeyring();
  return { keyId: ring.active?.id ?? null, saved: ring.saved, error: ring.damaged ? DAMAGED : null };
}

// One change at a time, so two can't each write a file without the other's key.
const writes = serial();

function change(edit: (stored: Stored | null) => Stored | null): Promise<void> {
  return writes(async () => {
    const stored = await readStored();
    if (stored === "damaged") throw new Error(DAMAGED);
    const changed = edit(stored);
    // Flushed first: a key file left empty by a power cut makes the encrypted copies unreadable.
    if (changed) await writeJson(keyFile(), changed, { durable: true });
  });
}

function entryOf(key: DriveKey, saved: boolean): Stored["keys"][number] {
  return { id: key.id, secret: key.secret.toString("base64"), createdAt: new Date().toISOString(), saved };
}

/** Makes the first key. With a key already there, that key stays. */
export function createDriveKey(): Promise<void> {
  return change((stored) => {
    if (stored) return null;
    const key = newDriveKey();
    return { version: 1, active: key.id, keys: [entryOf(key, false)] };
  });
}

/** Adds a key from its recovery code and encrypts new uploads with it. Earlier keys keep opening their files. */
export async function addDriveKey(code: string): Promise<void> {
  const secret = parseRecoveryCode(code);
  if (!secret) throw new Error(WRONG_RECOVERY_KEY);
  const key = driveKeyOf(secret);
  await change((stored) => ({
    version: 1,
    active: key.id,
    keys: [...(stored?.keys.filter((entry) => entry.id !== key.id) ?? []), entryOf(key, true)],
  }));
}

export async function getDriveRecoveryCode(): Promise<string> {
  const { active } = await loadDriveKeyring();
  if (!active) throw new Error("There's no encryption key yet.");
  return recoveryCodeOf(active.secret);
}

export function markDriveKeySaved(): Promise<void> {
  return change((stored) =>
    stored
      ? { ...stored, keys: stored.keys.map((entry) => (entry.id === stored.active ? { ...entry, saved: true } : entry)) }
      : null,
  );
}
