/** Opens share links on the phone, and finds whose post a link is of (ADR-47). */
import { fetch } from "expo/fetch";
import { askArgv, openLink, readAsked, withOpenedLink } from "@grabberx/shared/lib/open-link";
import type { LinkTools, OpenedLink } from "@grabberx/shared/lib/open-link";
import type { JobSpec } from "@grabberx/shared/lib/spec";
import { askPhoneEngine } from "../../modules/phone-downloads";

const WEB_TIMEOUT_MS = 10_000;
const MOST_KEPT = 50;

/** Never follows an answer by itself: `openLink` decides whether the next address is still the same site's. */
const web: LinkTools["web"] = async (url, method, headers) => {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), WEB_TIMEOUT_MS);
  try {
    const response = await fetch(url, { method, headers: { "accept-language": "en-US,en;q=0.9", ...headers }, redirect: "manual", credentials: "omit", signal: stop.signal });
    return { status: response.status, location: response.headers.get("location"), text: method === "GET" ? await response.text() : "" };
  } finally {
    clearTimeout(timer);
  }
};

const tools: LinkTools = {
  web,
  galleryDl: async (url) => {
    const output = await askPhoneEngine(askArgv(url));
    return output === null ? null : readAsked(output);
  },
};

const kept = new Map<string, Promise<OpenedLink>>();

/** Asked once for the form and the download it starts. An answer that says too little is asked for again. */
export function openLinkOnce(url: string): Promise<OpenedLink> {
  const before = kept.get(url);
  if (before) return before;
  const answer = openLink(url, tools);
  kept.set(url, answer);
  if (kept.size > MOST_KEPT) kept.delete(kept.keys().next().value!);
  void answer.then(
    (opened) => {
      if (!opened.ok || (opened.link.post && !opened.link.account)) kept.delete(url);
    },
    () => kept.delete(url),
  );
  return answer;
}

/** A download with its link opened, and whose folder it goes to. Throws what to say when a share link leads nowhere. */
export async function openForPhone(spec: JobSpec): Promise<{ spec: JobSpec; whose?: Pick<JobSpec, "site" | "account"> }> {
  const opened = await withOpenedLink(spec, openLinkOnce);
  if (!opened.ok) throw new Error(opened.error);
  return opened;
}
