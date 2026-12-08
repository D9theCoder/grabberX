import "server-only";
import { headers } from "next/headers";

/**
 * Whether the window asking is the desktop app's. Pages then render their desktop-only rows on the server, instead of
 * adding them once the browser finds the shell, which pushed everything below them down.
 */
export async function inDesktopShell(): Promise<boolean> {
  return /\bElectron\//.test((await headers()).get("user-agent") ?? "");
}
