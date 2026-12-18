import "server-only";
import { createCipheriv, createHash, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from "node:crypto";
import type { KeyObject } from "node:crypto";
import type { PhoneDriveGrant } from "@grabberx/shared/lib/drive-remote";
import { readDriveSignIn } from "@/server/drive/auth";
import { listHiddenDriveFiles } from "@/server/drive/catalog";
import { exportDriveKeys } from "@/server/drive/keys";
import { getDriveSettings } from "@/server/drive/settings";

/*
 * Handing a phone what it needs to read Google Drive by itself (ADR-37): the only way the Google sign-in and the
 * encryption keys ever leave this PC. The caller has checked "Can view Google Drive away from the PC" for that phone.
 *
 * A phone on Wi-Fi talks plain HTTP, so the answer is sealed to a P-256 key whose private half never leaves the phone:
 * ECDH with a key made for this one answer, HKDF-SHA256, AES-256-GCM. `GrantBox.kt` on the phone does the same.
 */

const DOMAIN = "grabberx.phone-drive.v1";

/** The phone's public key (base64 SPKI), or null when it isn't a P-256 one. */
export function parsePhoneKey(text: unknown): KeyObject | null {
  if (typeof text !== "string" || text.length > 200) return null;
  try {
    const key = createPublicKey({ key: Buffer.from(text, "base64"), format: "der", type: "spki" });
    return key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1" ? key : null;
  } catch {
    return null;
  }
}

const der = (key: KeyObject) => key.export({ format: "der", type: "spki" });

/** One spelling for one key, whatever base64 the phone wrote it in. */
export const phoneKeyText = (key: KeyObject) => der(key).toString("base64");

export function sealForPhone(phone: KeyObject, payload: object): NonNullable<PhoneDriveGrant["sealed"]> {
  const own = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const ephemeral = der(own.publicKey);
  const shared = diffieHellman({ privateKey: own.privateKey, publicKey: phone });
  const key = Buffer.from(hkdfSync("sha256", shared, Buffer.concat([ephemeral, der(phone)]), DOMAIN, 32));
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(DOMAIN));
  const data = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final(), cipher.getAuthTag()]);
  return { ephemeral: ephemeral.toString("base64"), nonce: nonce.toString("base64"), data: data.toString("base64") };
}

/** `held` names what the phone has already, so an unchanged answer carries no secret at all. */
export async function driveGrantFor(phone: KeyObject, held: string | null): Promise<PhoneDriveGrant> {
  const { enabled, rootFolderId } = await getDriveSettings();
  // Sync turned off, signed out, expired, or nothing uploaded yet: the phone has nothing to read.
  const signIn = enabled && rootFolderId ? await readDriveSignIn() : null;
  if (!signIn) return { ok: true, id: null };
  const payload = { ...signIn, rootFolderId, keys: await exportDriveKeys(), hidden: await listHiddenDriveFiles() };
  const id = createHash("sha256").update(`${DOMAIN} `).update(der(phone)).update(JSON.stringify(payload)).digest("hex").slice(0, 32);
  return held === id ? { ok: true, id } : { ok: true, id, sealed: sealForPhone(phone, { ...payload, id }) };
}
