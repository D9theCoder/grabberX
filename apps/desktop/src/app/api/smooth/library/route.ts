import type { AiStatus, SmoothLibrary } from "@grabberx/shared/lib/smooth-cache";
import { aiStatus } from "@/server/smooth/ai-runtime";
import { smoothLibrary } from "@/server/smooth/overview";

export const dynamic = "force-dynamic";

/** The saved and waiting smoothed videos and the AI engine's state, which the Settings page asks for while it shows. */
export async function GET(): Promise<Response> {
  const [library, engine] = await Promise.all([smoothLibrary(), aiStatus()]);
  return Response.json({ library, engine } satisfies { library: SmoothLibrary; engine: AiStatus }, { headers: { "cache-control": "no-store" } });
}
