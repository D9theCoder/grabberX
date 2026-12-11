export type PairingLink = { ok: true; baseUrl: string; token: string } | { ok: false; error: string };

const LINK = /^(https?):\/\/([a-z0-9.-]+|\[[0-9a-f:]+\])(:\d{1,5})?\/m\/pair\/?#([^\s#]+)$/i;
const TOKEN = /^[a-z2-7]{26}$/;

export function parsePairingLink(text: string): PairingLink {
  const match = LINK.exec(text.trim());
  const token = match?.[4]?.toLowerCase() ?? "";
  if (!match || !TOKEN.test(token)) {
    return { ok: false, error: "That isn't a grabberX pairing link. In grabberX on the PC, open Settings, then Phones, then Pair a phone." };
  }
  const scheme = match[1]!.toLowerCase();
  const host = match[2]!.toLowerCase();
  const port = match[3] ?? "";
  // Android apps don't trust the PC's self-made certificate, and the gateway answers both on one port.
  // A Tailscale Serve address has a real certificate and no plain HTTP, so it stays as it is.
  const keepHttps = scheme === "https" && host.endsWith(".ts.net") && port === "";
  return { ok: true, baseUrl: `${keepHttps ? "https" : "http"}://${host}${port}`, token };
}
