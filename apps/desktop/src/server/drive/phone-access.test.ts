import { createDecipheriv, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { PhoneDriveGrant } from "@grabberx/shared/lib/drive-remote";
import { hideDriveFile } from "@/server/drive/catalog";
import { driveKeyOf, fileCipher, openRecord } from "@/server/drive/crypto";
import { createDriveKey, DriveKeysDamagedError } from "@/server/drive/keys";
import { driveGrantFor, parsePhoneKey, phoneKeyText } from "@/server/drive/phone-access";
import { saveDriveRootFolderId, saveDriveSettings } from "@/server/drive/settings";
import { fileSandbox } from "@/test/kit";

const box = fileSandbox();
let home = "";
let homes = 0;

beforeEach(async () => {
  home = join(box.root, `home-${++homes}`);
  await mkdir(home);
  process.env.GATHER_HOME = home;
});

const b64 = (text: string) => Buffer.from(text, "base64");

/** What `GrantBox.kt` does on the phone, with its private key (PKCS #8) and its public one (SPKI). */
function openGrant(privateKey: string, publicKey: string, sealed: NonNullable<PhoneDriveGrant["sealed"]>): unknown {
  const shared = diffieHellman({
    privateKey: createPrivateKey({ key: b64(privateKey), format: "der", type: "pkcs8" }),
    publicKey: createPublicKey({ key: b64(sealed.ephemeral), format: "der", type: "spki" }),
  });
  const domain = "grabberx.phone-drive.v1";
  const key = Buffer.from(hkdfSync("sha256", shared, Buffer.concat([b64(sealed.ephemeral), b64(publicKey)]), domain, 32));
  const data = b64(sealed.data);
  const opener = createDecipheriv("aes-256-gcm", key, b64(sealed.nonce));
  opener.setAAD(Buffer.from(domain));
  opener.setAuthTag(data.subarray(-16));
  return JSON.parse(Buffer.concat([opener.update(data.subarray(0, -16)), opener.final()]).toString("utf8"));
}

function phone() {
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const publicKey = pair.publicKey.export({ format: "der", type: "spki" }).toString("base64");
  return { key: parsePhoneKey(publicKey)!, publicKey, privateKey: pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64") };
}

const signIn = (extra: object = {}) =>
  writeFile(join(home, "drive-auth.json"), JSON.stringify({ clientId: "client-1", clientSecret: "secret-1", accessToken: "access-1", refreshToken: "refresh-1", expired: false, ...extra }));

async function ready() {
  await saveDriveSettings({ enabled: true });
  await saveDriveRootFolderId("root-1");
  await signIn();
}

describe("parsePhoneKey", () => {
  it("takes a P-256 key and nothing else", () => {
    const { publicKey, key } = phone();
    expect(phoneKeyText(key)).toBe(publicKey);
    const other = (curve: string) => generateKeyPairSync("ec", { namedCurve: curve }).publicKey.export({ format: "der", type: "spki" }).toString("base64");
    for (const bad of [other("secp384r1"), other("secp256k1"), "", "bm90IGEga2V5", null, 5, "A".repeat(5000)]) expect(parsePhoneKey(bad)).toBeNull();
  });

  it("has one spelling for a key written in another base64", () => {
    const { publicKey } = phone();
    const respelled = publicKey.replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
    expect(phoneKeyText(parsePhoneKey(respelled)!)).toBe(publicKey);
  });
});

describe("driveGrantFor", () => {
  it("has nothing to give while sync is off, before the first upload, and when signed out or expired", async () => {
    const { key } = phone();
    const nothing = { ok: true, id: null };
    expect(await driveGrantFor(key, null)).toEqual(nothing);
    await signIn();
    await saveDriveSettings({ enabled: true });
    expect(await driveGrantFor(key, null)).toEqual(nothing);
    await saveDriveRootFolderId("root-1");
    expect((await driveGrantFor(key, null)).id).not.toBeNull();
    await signIn({ expired: true });
    expect(await driveGrantFor(key, null)).toEqual(nothing);
    await signIn({ refreshToken: undefined });
    expect(await driveGrantFor(key, null)).toEqual(nothing);
    await signIn();
    await saveDriveSettings({ enabled: false });
    expect(await driveGrantFor(key, null)).toEqual(nothing);
  });

  it("seals the sign-in, the keys and the hidden files to this phone, with nothing readable on the way", async () => {
    await ready();
    await createDriveKey();
    await hideDriveFile("alice", "Image/1_1.jpg");
    const own = phone();
    const answer = await driveGrantFor(own.key, null);
    const stored = JSON.parse(await readFile(join(home, "drive-key.json"), "utf8")) as { keys: { id: string; secret: string }[] };
    const [only] = stored.keys;
    expect(openGrant(own.privateKey, own.publicKey, answer.sealed!)).toEqual({
      clientId: "client-1",
      clientSecret: "secret-1",
      refreshToken: "refresh-1",
      rootFolderId: "root-1",
      keys: [{ id: only!.id, secret: only!.secret }],
      hidden: ["alice/Image/1_1.jpg"],
      id: answer.id,
    });
    const text = JSON.stringify(answer);
    for (const secret of ["secret-1", "refresh-1", "client-1", "access-1", only!.secret]) expect(text).not.toContain(secret);
    const other = phone();
    expect(() => openGrant(other.privateKey, other.publicKey, answer.sealed!)).toThrow();
  });

  it("answers with no secret while nothing changed, and again once something did", async () => {
    await ready();
    const { key } = phone();
    const first = await driveGrantFor(key, null);
    expect(await driveGrantFor(key, first.id)).toEqual({ ok: true, id: first.id });
    await hideDriveFile("alice", "Image/2_1.jpg");
    const second = await driveGrantFor(key, first.id);
    expect(second.id).not.toBe(first.id);
    expect(second.sealed).toBeDefined();
  });

  it("fails on a damaged key file rather than telling the phone there are no keys", async () => {
    await ready();
    await writeFile(join(home, "drive-key.json"), "{not json");
    await expect(driveGrantFor(phone().key, null)).rejects.toBeInstanceOf(DriveKeysDamagedError);
    expect(await readFile(join(home, "drive-key.json"), "utf8")).toBe("{not json");
  });
});

/** The phone's own tests read the same file (`FormatTest.kt`), so neither side can drift from the other. */
describe("the format the phone reads", () => {
  const load = async () =>
    JSON.parse(await readFile(new URL("../../../../mobile/modules/drive-viewer/fixtures/format-v1.json", import.meta.url), "utf8"));

  it("is still the one this PC reads and writes", async () => {
    const { key: named, file, folder } = await load();
    const key = driveKeyOf(b64(named.secret));
    expect(key.id).toBe(named.id);
    const salt = Buffer.from(file.salt, "base64url");
    const sealed = b64(file.sealed);
    const plain = b64(file.plain);
    const cipher = fileCipher(key, salt, { size: file.size, thumbBytes: file.thumbBytes, blockBytes: file.blockBytes });
    expect(sealed.subarray(0, 64).equals(cipher.header)).toBe(true);
    expect(cipher.openThumbnail(sealed.subarray(64, cipher.dataStart)).equals(b64(file.thumbnail))).toBe(true);
    expect(cipher.openBlocks(0, cipher.blocks - 1, sealed.subarray(cipher.dataStart)).equals(plain)).toBe(true);
    expect(cipher.sealBlock(1, plain.subarray(1024, 2048)).equals(sealed.subarray(cipher.blockStart(1), cipher.blockStart(2)))).toBe(true);
    expect(openRecord(key, salt, "file", Buffer.from(file.sealedRecord, "base64url"))).toEqual(file.record);
    expect(openRecord(key, Buffer.from(folder.salt, "base64url"), "folder", Buffer.from(folder.sealedRecord, "base64url"))).toEqual(folder.record);
  });

  it("opens the access sealed to the test phone", async () => {
    const { grant } = await load();
    expect(openGrant(grant.privateKey, grant.publicKey, grant.sealed)).toEqual(grant.payload);
  });
});
