import { exportMarks, importMarks } from "@/server/gallery-state";
import { isAllowedOrigin } from "@/server/hosts";

export const dynamic = "force-dynamic";

/** Far above the biggest file the app writes: 200 albums of 20,000 posts would be about this. */
const MAX_BYTES = 256 * 1024 * 1024;

const fail = (error: string, status: number) => Response.json({ ok: false, error }, { status });

/** Favorites, albums and resume points as one file. The phone gateway does not forward this route. */
export async function GET(): Promise<Response> {
  const day = new Date().toISOString().slice(0, 10);
  return new Response(await exportMarks(), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="grabberX favorites and albums ${day}.json"`,
      "cache-control": "no-store",
    },
  });
}

/** Adds what such a file holds to what is here. Nothing is taken away. */
export async function POST(request: Request): Promise<Response> {
  if (!isAllowedOrigin(request.headers.get("origin"))) return fail("That request didn't come from this app.", 403);
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES) return fail("That file is too big.", 413);
  try {
    const added = await importMarks(await request.text());
    return added ? Response.json({ ok: true, added }) : fail("That isn't a grabberX favorites and albums file.", 400);
  } catch (error) {
    console.error("grabberX: could not import favorites and albums.", error);
    return fail("The file couldn't be imported. Nothing was changed.", 500);
  }
}
