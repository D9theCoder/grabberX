import "server-only";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Whether an address is on the public internet. Loopback, private, carrier-grade NAT (Tailscale), link-local,
 * unspecified, multicast and reserved ranges are not, nor an IPv4 address written as IPv6.
 */
export function isPublicAddress(raw: string): boolean {
  const address = raw.trim().toLowerCase().replace(/^\[|\]$/g, "").split("%", 1)[0]!;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(address)?.[1];
  if (mapped) return isPublicAddress(mapped);
  if (isIP(address) === 4) {
    const [a = 0, b = 0] = address.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 192 && b === 0) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    return true;
  }
  if (isIP(address) === 6) {
    // One address has many spellings ("0:0:0:0:0:0:0:1" is "::1"); the URL parser writes the short one.
    const short = new URL(`http://[${address}]/`).hostname.slice(1, -1);
    if (short === "::" || short === "::1") return false;
    // Unique local (fc00::/7), link-local (fe80::/10), multicast (ff00::/8), the old site-local (fec0::/10).
    if (/^(f[cd]|fe[89a-f]|ff)[0-9a-f]{0,2}:/.test(short)) return false;
    // IPv4-compatible, NAT64, 6to4 and Teredo forms carry an IPv4 address inside; refused rather than unpacked.
    if (/^::(\d|[0-9a-f]{1,4}:)|^(64:ff9b|2002|2001:0?):/.test(short)) return false;
    return true;
  }
  return false;
}

export type Resolve = (host: string) => Promise<string[]>;
const resolveAll: Resolve = async (host) => (await lookup(host, { all: true, verbatim: true })).map((entry) => entry.address);

/**
 * True when `url` is http(s) and every address its host has is public. A phone with "Can start downloads" must not be
 * able to make the PC fetch its own loopback services, the LAN or the router (SSRF). gallery-dl looks the name up again
 * itself and follows redirects, so this stops the plain cases, not a server that answers with a redirect inward.
 */
export async function isPublicUrl(url: string, resolve: Resolve = resolveAll): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return isPublicAddress(host);
  const addresses = await resolve(host).catch(() => [] as string[]);
  return addresses.length > 0 && addresses.every(isPublicAddress);
}
