import { linkUrl, pathSegments, POST_ID } from "@grabberx/shared/lib/links";
import { siteDef } from "@grabberx/shared/lib/sites";

/**
 * Strictly parses an X/Twitter post URL (`https://x.com/<handle>/status/<id>`) and rebuilds the
 * canonical `https://x.com/<handle>/status/<id>` URL from the validated handle and numeric id.
 */
export function parseXPostUrl(raw: string): { handle: string; postId: string; canonicalUrl: string } | null {
  const text = raw.trim();
  const url = /^https?:\/\//i.test(text) ? linkUrl(text) : null;
  if (!url || url.username !== "" || url.password !== "" || url.port !== "") return null;
  if (!/^(?:(?:www|mobile|m)\.)?(?:x|twitter)\.com$/.test(url.hostname.toLowerCase())) return null;

  const [handle = "", segment = "", postId = ""] = pathSegments(url);
  if (segment.toLowerCase() !== "status" || handle.toLowerCase() === "i") return null;
  if (!siteDef("x").handlePattern.test(handle) || !POST_ID.test(postId)) return null;
  return { handle, postId, canonicalUrl: `https://x.com/${handle}/status/${postId}` };
}
