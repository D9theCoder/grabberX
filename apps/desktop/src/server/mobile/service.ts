import "server-only";
import { join } from "node:path";
import QRCode from "qrcode";
import { appPort, localKey, mobilePort } from "@/server/env";
import { listDevices, revokeAllDevices } from "@/server/mobile/devices";
import type { DeviceInfo } from "@/server/mobile/devices";
import { startGateway } from "@/server/mobile/gateway";
import type { GatewayHandle } from "@/server/mobile/gateway";
import { createMobileHooks, serveMobileMedia } from "@/server/mobile/hooks";
import { isPrivatePeer, lanAddresses } from "@/server/mobile/network";
import type { LanAddress } from "@/server/mobile/network";
import { createPairingToken, resetPairingState } from "@/server/mobile/pairing";
import { ensureMobileTls, generateLeafCert } from "@/server/mobile/tls";
import { serial } from "@/server/pool";
import { globalSingleton } from "@/server/singleton";
import { gatherHome, readJson, writeAtomic } from "@/server/store";

export const AUTO_OFF_CHOICES = [0, 1, 8] as const;
export type AutoOffHours = (typeof AUTO_OFF_CHOICES)[number];

interface SavedMobile {
  enabled: boolean;
  autoOffAt: number | null;
}

interface Running {
  handle: GatewayHandle;
  timer: NodeJS.Timeout | null;
  autoOffAt: number | null;
  ca: { keyPem: string; certPem: string } | null;
  /** What the phone pins: SHA-256 of the root's public key, base64url. */
  pin: string | null;
  /** The addresses the leaf certificate names. */
  certHosts: Set<string>;
}

// The Settings Server Action and instrumentation.ts can be bundled separately; one listener and one lock must exist.
const globalKey = Symbol.for("gather.mobile.service");
type WithRunning = typeof globalThis & { [globalKey]?: Running | null };

const running = (): Running | null => (globalThis as WithRunning)[globalKey] ?? null;
const setRunning = (value: Running | null) => {
  (globalThis as WithRunning)[globalKey] = value;
};

/** Serializes listener start/stop transitions so overlapping calls never race on the gateway port. */
const transition = globalSingleton("mobile.service.lock", serial);

const mobileFile = () => join(gatherHome(), "mobile.json");

async function readSaved(): Promise<SavedMobile> {
  const json = (await readJson(mobileFile())) as Partial<SavedMobile> | undefined;
  return { enabled: json?.enabled === true, autoOffAt: typeof json?.autoOffAt === "number" ? json.autoOffAt : null };
}

const writeSaved = (saved: SavedMobile) => writeAtomic(mobileFile(), JSON.stringify(saved, null, 2));

function stopListener(): Promise<void> {
  const current = running();
  if (!current) return Promise.resolve();
  if (current.timer) clearTimeout(current.timer);
  setRunning(null);
  return current.handle.close();
}

/** Closes the mobile gateway on server shutdown without altering saved settings or paired devices. */
export function stopMobileGateway(): Promise<void> {
  return transition(stopListener);
}

const certHostsFor = (...extra: string[]) => new Set(["127.0.0.1", "localhost", ...lanAddresses().map((entry) => entry.address), ...extra]);

/** Settings still opens while the list of phones can't be read. */
function pairedDevices(): DeviceInfo[] {
  try {
    return listDevices();
  } catch (error) {
    console.warn("grabberX: the paired phones couldn't be listed.", error);
    return [];
  }
}

/** A new leaf certificate that also names `host`, or null when there is no CA to sign it. */
function leafFor(current: Pick<Running, "ca" | "certHosts">, host: string): { key: string; cert: string } | null {
  if (!current.ca) return null;
  const hosts = certHostsFor(host);
  const leaf = generateLeafCert(current.ca, [...hosts]);
  current.certHosts = hosts;
  return { key: leaf.keyPem, cert: leaf.certPem + current.ca.certPem };
}

async function startListener(autoOffAt: number | null): Promise<void> {
  if (running()) return;
  const certHosts = certHostsFor();
  const tls = await ensureMobileTls(lanAddresses().map((entry) => entry.address)).catch((error) => {
    console.error("grabberX: could not generate a local TLS certificate for the mobile gallery.", error);
    return null;
  });
  const certs = { ca: tls ? { keyPem: tls.caKeyPem, certPem: tls.caCertPem } : null, pin: tls?.caPin ?? null, certHosts };
  const ensureHost = (localAddress: string) =>
    !localAddress || certs.certHosts.has(localAddress) || !isPrivatePeer(localAddress) ? null : leafFor(certs, localAddress);
  const handle = await startGateway({
    port: mobilePort(),
    upstreamPort: appPort(),
    upstreamKey: localKey(),
    ...createMobileHooks(),
    onMedia: serveMobileMedia,
    ...(tls ? { tls: { key: tls.leafKeyPem, cert: tls.leafCertPem + tls.caCertPem, ensureHost } } : {}),
  });
  let timer: NodeJS.Timeout | null = null;
  if (autoOffAt !== null) {
    // setTimeout cannot hold more than about 24 days; the longest choice here is 8 hours.
    timer = setTimeout(() => void disableMobileAccess({ forget: false }), Math.max(0, autoOffAt - Date.now()));
    timer.unref();
  }
  // `certs` itself is kept, so what `ensureHost` adds and what a pairing adds stay one list.
  setRunning(Object.assign(certs, { handle, timer, autoOffAt }));
}

/** How soon a port that was taken is tried again: soon at first, then once a minute for as long as sharing is on. */
const RETRY_MS = [2000, 5000, 15_000, 60_000];

/**
 * Called once from instrumentation.ts. Does nothing unless the user turned sharing on and it has not run out. The port
 * can be taken for a while (the grabberX before an update still closing, Windows holding it back after a start), and
 * every phone would be without the PC until the next restart if it were tried once only.
 */
export function startMobileIfEnabled(attempt = 0): Promise<void> {
  return transition(async () => {
    const saved = await readSaved();
    if (!saved.enabled || running()) return;
    if (saved.autoOffAt !== null && saved.autoOffAt <= Date.now()) return writeSaved({ enabled: false, autoOffAt: null });
    await startListener(saved.autoOffAt).catch((error) => {
      if (attempt < RETRY_MS.length) console.error("grabberX: could not start the mobile gallery; trying again.", error);
      setTimeout(() => void startMobileIfEnabled(attempt + 1), RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)]).unref();
    });
  });
}

export function enableMobileAccess(hours: AutoOffHours): Promise<void> {
  return transition(async () => {
    const autoOffAt = hours === 0 ? null : Date.now() + hours * 3600_000;
    await stopListener();
    await startListener(autoOffAt);
    await writeSaved({ enabled: true, autoOffAt });
  });
}

export function disableMobileAccess({ forget }: { forget: boolean }): Promise<void> {
  return transition(async () => {
    await stopListener();
    resetPairingState();
    await writeSaved({ enabled: false, autoOffAt: null });
    if (forget) await revokeAllDevices();
  });
}

export interface MobileStatus {
  enabled: boolean;
  running: boolean;
  port: number;
  addresses: LanAddress[];
  autoOffAt: number | null;
  devices: DeviceInfo[];
}

export async function getMobileStatus(): Promise<MobileStatus> {
  const saved = await readSaved();
  return {
    enabled: saved.enabled,
    running: running() !== null,
    port: running()?.handle.port ?? mobilePort(),
    addresses: lanAddresses(),
    autoOffAt: saved.autoOffAt,
    devices: pairedDevices(),
  };
}

export interface PairingOffer {
  url: string;
  svg: string;
  expiresAt: number;
  addressKind: LanAddress["kind"];
}

/**
 * The pairing secret goes after the "#", which a browser never sends in a request, with the pin of the PC's root after
 * a ".": `https://<ip>:<port>/m/pair#<token>.<pin>`. The phone talks to this PC over HTTPS from then on and trusts no
 * certificate but one its root signed (ADR-18). Without a root there is no safe way to pair, so no code is made.
 */
export async function createPairingOffer(address?: string): Promise<PairingOffer | null> {
  let current = running();
  if (!current?.pin) return null;
  const options = lanAddresses();
  // Only an address this PC really has may be put into a QR code; the caller picks among them.
  const chosen = options.find((entry) => entry.address === address) ?? options[0];
  if (!chosen) return null;
  // If the PC gained a new LAN or Tailscale IP after the gateway started, refresh the leaf cert SANs
  // so HTTPS pairing doesn't fail with ERR_CERT_COMMON_NAME_INVALID.
  if (!current.certHosts.has(chosen.address)) {
    const leaf = current.handle.setTlsContext ? leafFor(current, chosen.address) : null;
    if (leaf) {
      current.handle.setTlsContext!(leaf);
    } else {
      const { autoOffAt } = current;
      await transition(async () => {
        if (!running()) return;
        await stopListener();
        await startListener(autoOffAt);
      });
      current = running();
      if (!current?.pin) return null;
    }
  }
  const { token, expiresAt } = createPairingToken();
  const url = `https://${chosen.address}:${current.handle.port}/m/pair#${token}.${current.pin}`;
  const svg = await QRCode.toString(url, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
  return { url, svg, expiresAt, addressKind: chosen.kind };
}
