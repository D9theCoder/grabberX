interface KnownPc {
  baseUrl: string;
  /** The PC's own certificate pin, from a pairing over HTTPS. It stays the same when the PC's address changes. */
  pin?: string;
}

/**
 * Whether `next` is certainly another PC than `before`. Addresses can't tell: a PC gets a new one from its router, or is
 * paired over Tailscale the second time. When nothing says for sure it counts as the same, because the other answer
 * deletes everything this phone keeps; what another PC doesn't have then leaves by itself.
 */
export function isOtherPc(before: KnownPc, next: KnownPc): boolean {
  return before.pin !== undefined && next.pin !== undefined && before.pin !== next.pin;
}
