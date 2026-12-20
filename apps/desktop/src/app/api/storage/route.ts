import { pcStorage } from "@/server/storage";

export const dynamic = "force-dynamic";

/** A route, not an action: Next runs actions one at a time, and looking at every cached file would hold up a save. */
export async function GET(): Promise<Response> {
  try {
    return Response.json(await pcStorage(), { headers: { "cache-control": "no-store" } });
  } catch (error) {
    console.error("grabberX: could not read what is stored.", error);
    return Response.json({ error: "The sizes couldn't be read." }, { status: 500 });
  }
}
