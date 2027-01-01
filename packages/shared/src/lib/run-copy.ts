import { formatCount } from "./format";
import { siteDef } from "./sites";
import { CONTENT_LABELS, storiesNeedSignIn, storiesOf, takesPosts } from "./stories";
import type { ErrorKind, Run } from "./spec";

/** What the user reads when a run ends. Returns null while it is still going. */
export function endMessage(run: Run, galleryDlPath: string): { tone: "info" | "danger"; text: string } | null {
  const info = (text: string) => ({ tone: "info" as const, text });
  const danger = (text: string) => ({ tone: "danger" as const, text });
  const { label, hosts } = siteDef(run.spec.site);
  const site = run.spec.site === "url" ? "The site" : label;
  const host = hosts[0] ?? "the site";

  switch (run.status) {
    case "done":
      if (run.storyError) return danger(storyErrorText(run, run.storyError, site, host));
      if (run.counts.saved > 0) return null;
      return info(takesPosts(run.spec) ? "Up to date · nothing new since last run." : noStoriesText(run, label));
    case "stopped":
      return info("Stopped. Unfinished files were removed.");
    case "interrupted":
      if (run.phone) return info("Your phone downloaded this by itself. Its files are still on their way.");
      return info("The app restarted during this run. Unfinished files were removed.");
    case "failed":
      switch (run.errorKind) {
        case "auth":
          return danger(`${site} asked for a login. Open ${host} in Firefox, sign in, then run again.`);
        case "notFound":
          return danger(
            run.pausedAccount
              ? "This account is gone or was taken down. Updates for it are now paused."
              : "This account doesn't exist or its posts are protected.",
          );
        case "otherAccount":
          return danger(`@${run.spec.account} now belongs to another account, so nothing was added to this album. If the account has a new username, set it in the Library with Set account. To download the new one, give it another folder name.`);
        case "rateLimit":
          return danger(`${site} is limiting requests. Wait about 15 minutes, or set Wait between pages to 2 s.`);
        case "diskFull":
          return danger(`The drive is full. ${formatCount(run.counts.saved)} files were saved before it stopped.`);
        case "unsupported":
          return danger("No photos or videos were found on this page. Some sites show them only in a browser.");
        case "browserCheck":
          return danger("This site checks for a real person. Run it again on this PC, and pass the check in the browser that opens. Some sites refuse even after that.");
        case "binaryMissing":
          return danger(`gallery-dl wasn't found at ${galleryDlPath}. Set the path in Settings.`);
        default:
          return danger("The run failed. Check the log for details.");
      }
    default:
      return null;
  }
}

const storyNames = (run: Run) => storiesOf(run.spec).map((kind) => CONTENT_LABELS[kind].toLowerCase()).join(" and ");

/** The posts were saved; what kept the stories away is all there is to tell. */
function storyErrorText(run: Run, kind: ErrorKind, site: string, host: string): string {
  const names = storyNames(run);
  const what = takesPosts(run.spec) ? `The posts are up to date, but not the ${names}: ` : `Not all ${names} could be read: `;
  if (kind === "auth") return `${what}${site} shows them only to someone who is signed in. Open ${host} in Firefox, sign in, then run again.`;
  if (kind === "rateLimit") return `${what}${site} is limiting requests. The next update tries again.`;
  return `${what}${site} didn't give all of them. The next update tries again, and the log has the details.`;
}

function noStoriesText(run: Run, site: string): string {
  const none = `No new ${storyNames(run)}.`;
  if (run.counts.skipped > 0) return none;
  return storiesNeedSignIn(run.spec.site) && run.spec.advanced.cookies.browser === "none"
    ? `${none} ${site} shows them only to someone who is signed in: choose your browser at Cookies from.`
    : `${none} The account may have none right now.`;
}

export function isActiveStatus(status: Run["status"]): boolean {
  return status === "queued" || status === "running" || status === "stopping";
}
