import { formatCount } from "./format";
import { siteDef } from "./sites";
import type { Run } from "./spec";

/** What the user reads when a run ends. Returns null while it is still going. */
export function endMessage(run: Run, galleryDlPath: string): { tone: "info" | "danger"; text: string } | null {
  const info = (text: string) => ({ tone: "info" as const, text });
  const danger = (text: string) => ({ tone: "danger" as const, text });
  const { label, hosts } = siteDef(run.spec.site);
  const site = run.spec.site === "url" ? "The site" : label;
  const host = hosts[0] ?? "the site";

  switch (run.status) {
    case "done":
      return run.counts.saved === 0 ? info("Up to date · nothing new since last run.") : null;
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

export function isActiveStatus(status: Run["status"]): boolean {
  return status === "queued" || status === "running" || status === "stopping";
}
