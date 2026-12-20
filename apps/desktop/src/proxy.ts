import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { appPort, localKey } from "@/server/env";
import { isAllowedHost } from "@/server/hosts";

/** The one route the Electron shell asks before its window exists, to know the server is up. */
const OPEN_PATHS = new Set(["/api/health"]);

const refuse = (text: string) =>
  new NextResponse(`${text}\n`, { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });

/** Compares two strings without stopping at the first difference, so the time taken says nothing about the key. */
function sameKey(given: string | null, expected: string): boolean {
  if (given === null || given.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < expected.length; index++) difference |= given.charCodeAt(index) ^ expected.charCodeAt(index);
  return difference === 0;
}

/**
 * Every request passes three checks:
 * - DNS rebinding: a page on another domain must not reach this app through a mapped hostname.
 * - Cross-site: a browser that says the request came from another site (an `<img>` on a web page probing which files
 *   the user has) is refused. The window's own requests are same-origin, typed addresses are "none", and the phone
 *   gateway goes server to server with no such header.
 * - Local programs: in the packaged app the shell sends a per-launch key on every request from its window, and the
 *   gateway on what it passes on. Another program or Windows user on this PC can't send it, so it can't drive the app
 *   (run a program through a server action, read the library) over loopback.
 */
export function proxy(request: NextRequest): Response {
  if (!isAllowedHost(request.headers.get("host"))) return refuse(`grabberX only answers on 127.0.0.1:${appPort()}.`);
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") return refuse("grabberX only answers its own pages.");
  const key = localKey();
  if (key && !OPEN_PATHS.has(request.nextUrl.pathname) && !sameKey(request.headers.get("x-gather-local"), key)) {
    return refuse("grabberX only answers its own window.");
  }
  return NextResponse.next();
}
