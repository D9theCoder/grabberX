import "server-only";
import { createHash, createPrivateKey, createPublicKey, createSign, generateKeyPairSync, randomBytes, X509Certificate } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { join } from "node:path";
import { readText } from "@/server/fs-retry";
import { gatherHome, writeAtomic } from "@/server/store";

// ASN.1 DER primitives for X.509 v3 certificate generation (RFC 5280) signed with ECDSA P-256 + SHA-256.

/** The big-endian bytes of a non-negative integer, at least one. */
function bigEndian(value: number): number[] {
  const bytes: number[] = [];
  do {
    bytes.unshift(value % 256);
    value = Math.floor(value / 256);
  } while (value > 0);
  return bytes;
}

function tlv(tag: number, ...content: (Buffer | number[])[]): Buffer {
  const body = Buffer.concat(content.map((part) => Buffer.from(part)));
  const length = body.length < 128 ? [body.length] : [0x80 | bigEndian(body.length).length, ...bigEndian(body.length)];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
}

const seq = (...items: Buffer[]) => tlv(0x30, ...items);
const bool = (value: boolean) => tlv(0x01, [value ? 0xff : 0x00]);
const octets = (content: Buffer) => tlv(0x04, content);
const bits = (content: Buffer | number[], unused = 0) => tlv(0x03, [unused], content);

/** A positive INTEGER: no leading zeros, except the one that keeps the top bit from reading as a sign. */
function int(value: number | Buffer): Buffer {
  let bytes = typeof value === "number" ? Buffer.from(bigEndian(value)) : value;
  while (bytes.length > 1 && bytes[0] === 0 && (bytes[1]! & 0x80) === 0) bytes = bytes.subarray(1);
  return tlv(0x02, bytes[0]! & 0x80 ? [0] : [], bytes);
}

function oid(dotted: string): Buffer {
  const [first, second, ...rest] = dotted.split(".").map(Number);
  // Base 128, with the top bit set on every byte but the last.
  const base128 = (value: number) => {
    const bytes = [value & 0x7f];
    for (let left = Math.floor(value / 128); left > 0; left = Math.floor(left / 128)) bytes.unshift((left & 0x7f) | 0x80);
    return bytes;
  };
  return tlv(0x06, [40 * first! + second!, ...rest.flatMap(base128)]);
}

/** UTCTime up to 2049, GeneralizedTime after, as RFC 5280 asks. */
function time(date: Date): Buffer {
  const stamp = date.toISOString().replace(/\.\d+Z$/, "Z").replace(/[-:T]/g, "");
  const year = date.getUTCFullYear();
  return year >= 1950 && year <= 2049 ? tlv(0x17, Buffer.from(stamp.slice(2), "ascii")) : tlv(0x18, Buffer.from(stamp, "ascii"));
}

function name(commonName: string): Buffer {
  const rdn = (id: string, value: string) => tlv(0x31, seq(oid(id), tlv(0x0c, Buffer.from(value, "utf8"))));
  return seq(rdn("2.5.4.10", "grabberX"), rdn("2.5.4.3", commonName));
}

const extension = (id: string, critical: boolean, value: Buffer) => seq(oid(id), ...(critical ? [bool(true)] : []), octets(value));

// ecdsa-with-SHA256 (1.2.840.10045.4.3.2) — RFC 5758 specifies parameters MUST be omitted
const ALG_ECDSA_SHA256 = seq(oid("1.2.840.10045.4.3.2"));

function readTlv(der: Buffer, offset: number): { tag: number; start: number; end: number } {
  if (offset + 2 > der.length) throw new Error("Truncated DER element.");
  let length = der[offset + 1]!;
  let start = offset + 2;
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count === 0 || start + count > der.length) throw new Error("Invalid DER length.");
    length = 0;
    for (let i = 0; i < count; i++) length = length * 256 + der[start + i]!;
    start += count;
  }
  if (start + length > der.length) throw new Error("DER element exceeds buffer.");
  return { tag: der[offset]!, start, end: start + length };
}

/** The key identifier of RFC 5280 4.2.1.2: SHA-1 of the SubjectPublicKeyInfo's bit string, without the unused-bits byte. */
function keyIdentifierOf(spki: Buffer): Buffer {
  const algorithm = readTlv(spki, readTlv(spki, 0).start);
  const key = readTlv(spki, algorithm.end);
  if (key.tag !== 0x03 || spki[key.start] !== 0) throw new Error("Expected subjectPublicKey BIT STRING.");
  return createHash("sha1").update(spki.subarray(key.start + 1, key.end)).digest();
}

/** The subject Name of a certificate, byte for byte, to use as the issuer of what it signs. */
function subjectOf(cert: Buffer): Buffer {
  const tbs = readTlv(cert, readTlv(cert, 0).start);
  let pos = tbs.start;
  const first = readTlv(cert, pos);
  if (first.tag === 0xa0) pos = first.end;
  // Past serialNumber, signature, issuer and validity.
  for (let skipped = 0; skipped < 4; skipped++) pos = readTlv(cert, pos).end;
  return cert.subarray(pos, readTlv(cert, pos).end);
}

const toPem = (der: Buffer) => `-----BEGIN CERTIFICATE-----\n${(der.toString("base64").match(/.{1,64}/g) ?? []).join("\n")}\n-----END CERTIFICATE-----\n`;

interface CertRequest {
  issuer: Buffer;
  subject: Buffer;
  issuerKey: KeyObject;
  /** How long it is valid, counted from now; it starts a day early for a phone with a slow clock. */
  days: number;
  now: Date;
  extensions: (subjectKeyId: Buffer) => Buffer[];
}

function certificate(spki: Buffer, request: CertRequest): Buffer {
  const at = (days: number) => time(new Date(request.now.getTime() + days * 24 * 3600_000));
  const serial = randomBytes(16);
  serial[0] = (serial[0]! & 0x7f) | 0x01;
  const tbs = seq(
    tlv(0xa0, int(2)), // v3
    int(serial),
    ALG_ECDSA_SHA256,
    request.issuer,
    seq(at(-1), at(request.days)),
    request.subject,
    spki,
    tlv(0xa3, seq(...request.extensions(keyIdentifierOf(spki)))),
  );
  return seq(tbs, ALG_ECDSA_SHA256, bits(createSign("SHA256").update(tbs).end().sign(request.issuerKey)));
}

/**
 * What the root may sign for (RFC 5280 4.2.1.10): the private, Tailscale and link-local addresses a phone reaches the
 * PC on, and "localhost". Should someone install the root on a phone, it still can't vouch for any public site.
 */
const PERMITTED_IP_RANGES: [number[], number[]][] = [
  [[10, 0, 0, 0], [255, 0, 0, 0]],
  [[172, 16, 0, 0], [255, 240, 0, 0]],
  [[192, 168, 0, 0], [255, 255, 0, 0]],
  [[100, 64, 0, 0], [255, 192, 0, 0]],
  [[169, 254, 0, 0], [255, 255, 0, 0]],
  [[127, 0, 0, 0], [255, 0, 0, 0]],
  // fc00::/7 (Tailscale's fd7a:… included), fe80::/10, ::1/128.
  [[0xfc, ...new Array<number>(15).fill(0)], [0xfe, ...new Array<number>(15).fill(0)]],
  [[0xfe, 0x80, ...new Array<number>(14).fill(0)], [0xff, 0xc0, ...new Array<number>(14).fill(0)]],
  [[...new Array<number>(15).fill(0), 1], new Array<number>(16).fill(0xff)],
];

function nameConstraints(): Buffer {
  const subtrees = [
    ...PERMITTED_IP_RANGES.map(([address, mask]) => seq(tlv(0x87, address, mask))),
    seq(tlv(0x82, Buffer.from("localhost", "ascii"))),
  ];
  return seq(tlv(0xa0, ...subtrees));
}

/** Marks a saved root made with the name constraints above; one without them is replaced. */
const CA_VERSION = 2;

const newKeyPair = () => generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const pkcs8 = (key: KeyObject) => key.export({ type: "pkcs8", format: "pem" }).toString();
const CA_NAME = "grabberX Local Root CA";

export function generateRootCa(now = new Date()): { keyPem: string; certPem: string; certDer: Buffer } {
  const { privateKey, publicKey } = newKeyPair();
  const certDer = certificate(publicKey.export({ type: "spki", format: "der" }), {
    issuer: name(CA_NAME),
    subject: name(CA_NAME),
    issuerKey: privateKey,
    days: 3650,
    now,
    extensions: (keyId) => [
      extension("2.5.29.19", true, seq(bool(true), int(0))),
      // KeyUsage: keyCertSign (bit 5) | cRLSign (bit 6) -> 0x06 with 1 unused bit
      extension("2.5.29.15", true, bits([0x06], 1)),
      extension("2.5.29.30", true, nameConstraints()),
      extension("2.5.29.14", false, octets(keyId)),
      extension("2.5.29.35", false, seq(tlv(0x80, keyId))),
    ],
  });
  return { keyPem: pkcs8(privateKey), certPem: toPem(certDer), certDer };
}

function ipv4Bytes(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN));
  return nums.every((n) => n >= 0 && n <= 255) ? nums : null;
}

function ipv6Bytes(raw: string): number[] | null {
  const ip = raw.split("%", 1)[0] ?? "";
  const halves = ip.split("::");
  if (!ip.includes(":") || halves.length > 2) return null;

  // Each group as two bytes; an IPv4 tail is already four.
  const groups = (part: string): number[] | null => {
    if (part === "") return [];
    const bytes: number[] = [];
    for (const [index, token] of part.split(":").entries()) {
      const v4 = token.includes(".") && index === part.split(":").length - 1 ? ipv4Bytes(token) : null;
      if (v4) bytes.push(...v4);
      else if (/^[0-9a-f]{1,4}$/i.test(token)) bytes.push(Number.parseInt(token, 16) >> 8, Number.parseInt(token, 16) & 0xff);
      else return null;
    }
    return bytes;
  };

  const head = groups(halves[0]!);
  const tail = halves.length === 2 ? groups(halves[1]!) : [];
  if (!head || !tail) return null;
  if (halves.length === 1) return head.length === 16 ? head : null;
  const zeros = 16 - head.length - tail.length;
  return zeros >= 2 ? [...head, ...new Array<number>(zeros).fill(0), ...tail] : null;
}

export function generateLeafCert(ca: { keyPem: string; certPem: string }, hosts: string[], now = new Date()): { keyPem: string; certPem: string } {
  const issuerKey = createPrivateKey(ca.keyPem);
  const issuerKeyId = keyIdentifierOf(createPublicKey(issuerKey).export({ type: "spki", format: "der" }));
  let issuer = name(CA_NAME);
  if (ca.certPem) {
    const caCert = new X509Certificate(ca.certPem);
    if (!caCert.checkPrivateKey(issuerKey)) throw new Error("CA private key does not match CA certificate.");
    issuer = subjectOf(caCert.raw);
  }

  // Subject alternative names: [2] is a DNS name, [7] an IP address.
  const names = new Set(["localhost", "127.0.0.1", ...hosts.map((host) => host.trim().toLowerCase()).filter(Boolean)]);
  const sans = [...names].map((host) => {
    const ip = ipv4Bytes(host) ?? ipv6Bytes(host);
    return ip ? tlv(0x87, ip) : tlv(0x82, Buffer.from(host, "ascii"));
  });

  const { privateKey, publicKey } = newKeyPair();
  const certDer = certificate(publicKey.export({ type: "spki", format: "der" }), {
    issuer,
    subject: name("grabberX Mobile Gallery"),
    issuerKey,
    // Apple/Chromium enforce max 398 days for leaf certificates
    days: 365,
    now,
    extensions: (keyId) => [
      extension("2.5.29.19", true, seq()), // cA = FALSE
      // KeyUsage: digitalSignature (bit 0) -> 0x80 with 7 unused bits
      extension("2.5.29.15", true, bits([0x80], 7)),
      // ExtendedKeyUsage: serverAuth
      extension("2.5.29.37", false, seq(oid("1.3.6.1.5.5.7.3.1"))),
      extension("2.5.29.17", false, seq(...sans)),
      extension("2.5.29.14", false, octets(keyId)),
      extension("2.5.29.35", false, seq(tlv(0x80, issuerKeyId))),
    ],
  });
  return { keyPem: pkcs8(privateKey), certPem: toPem(certDer) };
}

/**
 * What the phone pins (ADR-18): SHA-256 of the root's SubjectPublicKeyInfo, base64url. It goes in the pairing code, so
 * a phone trusts only the PC whose code it scanned, and nothing on the network can stand in for it.
 */
export function spkiPin(certPem: string): string {
  const spki = new X509Certificate(certPem).publicKey.export({ type: "spki", format: "der" });
  return createHash("sha256").update(spki).digest("base64url");
}

interface StoredCa {
  keyPem: string;
  certPem: string;
  createdAt: string;
  version?: number;
}

/** Null when there is no file. One that is there but can't be opened throws: a new root would turn away every paired phone. */
const readCaFile = (file: string): Promise<string | null> =>
  readText(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });

/** The saved CA while it is a CA of this version, matches its key and has more than a month left. "over": its time has passed. */
function parseCa(text: string): StoredCa | "over" | "damaged" {
  try {
    const raw = JSON.parse(text) as Partial<StoredCa> | null;
    if (typeof raw?.keyPem !== "string" || typeof raw.certPem !== "string") return "damaged";
    if (raw.version !== CA_VERSION) return "over";
    const parsed = new X509Certificate(raw.certPem);
    if (!parsed.ca || !parsed.checkPrivateKey(createPrivateKey(raw.keyPem))) return "damaged";
    if (parsed.validToDate.getTime() <= Date.now() + 30 * 24 * 3600_000) return "over";
    return { keyPem: raw.keyPem, certPem: raw.certPem, createdAt: raw.createdAt ?? new Date().toISOString(), version: CA_VERSION };
  } catch {
    return "damaged";
  }
}

/** Every paired phone trusts only this root, so a damaged file goes on from its copy, and is kept aside for a repair by hand. */
async function savedCa(file: string): Promise<StoredCa | null> {
  const copy = `${file}.bak`;
  const text = await readCaFile(file);
  const saved = text === null ? null : parseCa(text);
  if (saved !== null && typeof saved === "object") {
    if ((await readCaFile(copy)) !== text) await writeAtomic(copy, text!);
    return saved;
  }
  if (saved !== "damaged") return null;
  await writeAtomic(`${file}.damaged-${Date.now()}`, text!);
  const kept = await readCaFile(copy);
  const before = kept === null ? null : parseCa(kept);
  if (before === null || typeof before !== "object") {
    console.warn("grabberX: mobile-ca.json was damaged, so phones have to pair again. The damaged file was kept beside it.");
    return null;
  }
  console.warn("grabberX: mobile-ca.json was damaged, so its copy is used.");
  await writeAtomic(file, kept!);
  return before;
}

export async function ensureMobileTls(hosts: string[]) {
  const file = join(gatherHome(), "mobile-ca.json");
  let ca = await savedCa(file);
  if (!ca) {
    const fresh = generateRootCa();
    ca = { keyPem: fresh.keyPem, certPem: fresh.certPem, createdAt: new Date().toISOString(), version: CA_VERSION };
    const text = JSON.stringify(ca, null, 2);
    await writeAtomic(file, text);
    await writeAtomic(`${file}.bak`, text);
  }
  const leaf = generateLeafCert(ca, hosts);
  return {
    caKeyPem: ca.keyPem,
    caCertPem: ca.certPem,
    caPin: spkiPin(ca.certPem),
    leafKeyPem: leaf.keyPem,
    leafCertPem: leaf.certPem,
  };
}
