import "server-only";
import { cookieFlags } from "@grabberx/shared/lib/command";
import { askArgv, openLink, readAsked, withOpenedLink } from "@grabberx/shared/lib/open-link";
import type { LinkTools, OpenedLink, OpenedSpec } from "@grabberx/shared/lib/open-link";
import { siteKey } from "@grabberx/shared/lib/request-site";
import { SITE_IDS } from "@grabberx/shared/lib/spec";
import type { Advanced, SiteId } from "@grabberx/shared/lib/spec";
import { envLinksBase } from "@/server/env";
import { askGalleryDl } from "@/server/gallery-dl-output";
import { FIRST_PAGE, requestBudget } from "@/server/request-budget";
import { getSettings } from "@/server/store";

const WEB_TIMEOUT_MS = 10_000;
/** Enough for the part of a page that says whose it is. */
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const KEPT_MS = 60 * 60_000;
/** The form asks, and a moment later the download it starts does: an answer that says nothing isn't asked for twice. */
const EMPTY_KEPT_MS = 60_000;
const MOST_KEPT = 200;

const kept = new Map<string, { until: number; answer: Promise<OpenedLink> }>();

async function textOf(response: Response): Promise<string> {
  if (!response.body) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    chunks.push(chunk);
    size += chunk.length;
    if (size >= MAX_TEXT_BYTES) break;
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Never follows an answer by itself: `openLink` decides whether the next address is still the same site's. */
const web: LinkTools["web"] = async (url, method, headers) => {
  const base = envLinksBase();
  const response = await fetch(base ? `${base}/${encodeURIComponent(url)}` : url, {
    method,
    headers: { "accept-language": "en-US,en;q=0.9", ...headers },
    redirect: "manual",
    signal: AbortSignal.timeout(WEB_TIMEOUT_MS),
  });
  return { status: response.status, location: response.headers.get("location"), text: method === "GET" ? await textOf(response) : "" };
};

const toolsWith = (cookies: Advanced["cookies"] | undefined): LinkTools => ({
  web,
  galleryDl: async (url) => {
    const settings = await getSettings();
    const key = siteKey({ site: "url", account: url });
    // The site asked for a pause: a download would wait as well, and then says so itself.
    if ((await requestBudget.heldUntil(key)) !== null) return null;
    await requestBudget.spend(key, FIRST_PAGE);
    const output = await askGalleryDl(askArgv(url, cookieFlags(cookies ?? settings.cookies)), settings);
    return output === undefined ? null : readAsked(output);
  },
});

/** Opens a link `unopened` found, once for the form and the download it starts. */
export function openLinkOnce(url: string, cookies?: Advanced["cookies"]): Promise<OpenedLink> {
  const now = Date.now();
  const before = kept.get(url);
  if (before && before.until > now) return before.answer;
  const answer = openLink(url, toolsWith(cookies));
  const entry = { until: now + KEPT_MS, answer };
  kept.delete(url);
  kept.set(url, entry);
  if (kept.size > MOST_KEPT) kept.delete(kept.keys().next().value!);
  void answer.then(
    (opened) => {
      // A link that couldn't be reached is asked again at once, as pressing Download does.
      if (!opened.ok) kept.delete(url);
      else if (opened.link.post && !opened.link.account) entry.until = Date.now() + EMPTY_KEPT_MS;
    },
    () => kept.delete(url),
  );
  return answer;
}

interface Given {
  site: SiteId;
  account: string;
  folder?: string;
  advanced?: Partial<Advanced>;
}

const isGiven = (input: unknown): input is Given => {
  const { site, account } = (input ?? {}) as Partial<Record<keyof Given, unknown>>;
  return typeof account === "string" && account.length <= 2048 && SITE_IDS.some((id) => id === site);
};

/** What a form or a phone sent, with its link opened. */
export async function openInput<T>(input: T): Promise<OpenedSpec<T>> {
  if (!isGiven(input)) return { ok: true, spec: input };
  return (await withOpenedLink(input, (url) => openLinkOnce(url, input.advanced?.cookies))) as OpenedSpec<T>;
}
