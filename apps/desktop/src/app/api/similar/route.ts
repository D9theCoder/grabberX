import { MediaPathError } from "@/server/media";
import { similarTo } from "@/server/similar";

export const dynamic = "force-dynamic";

/** The files that look most like one. The phone gateway does not forward this route; phones have their own. */
export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  try {
    return Response.json(await similarTo(params.get("account") ?? "", params.get("path") ?? ""), { headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (error instanceof MediaPathError) return Response.json({ error: error.message }, { status: error.status });
    console.error("grabberX: could not compare pictures.", error);
    return Response.json({ error: "The pictures couldn't be compared." }, { status: 500 });
  }
}
