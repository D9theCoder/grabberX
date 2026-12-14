/** Reading pasted links and the ids in them. */

export const POST_ID = /^\d{1,30}$/;

/** A pasted link: with its scheme, or a host and a path such as "x.com/name". A bare handle is not one. */
export function linkUrl(input: string): URL | null {
  const bare = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+\//.test(input) ? `https://${input}` : null;
  const candidate = /^https?:\/\//i.test(input) ? input : bare;
  if (!candidate) return null;
  try {
    return new URL(candidate);
  } catch {
    return null;
  }
}

export const pathSegments = (url: URL): string[] => url.pathname.split("/").filter(Boolean);

/** Whether `host` is one of the domains or a subdomain of it. */
export const isHost = (host: string, ...domains: string[]): boolean =>
  domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
