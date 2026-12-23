import type { SmoothLibrary } from "@grabberx/shared/lib/smooth-cache";
import { smoothLibrary } from "@/server/smooth/overview";

export const dynamic = "force-dynamic";

/** The saved and waiting smoothed videos, which the Settings page asks for while it shows. */
export async function GET(): Promise<Response> {
  return Response.json({ library: await smoothLibrary() } satisfies { library: SmoothLibrary }, { headers: { "cache-control": "no-store" } });
}
