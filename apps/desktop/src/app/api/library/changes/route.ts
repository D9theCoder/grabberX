import { accountChanges } from "@/server/account-page";
import { MediaPathError } from "@/server/media";

export const dynamic = "force-dynamic";

/** What changed on an open account page since the file list it has. The phone gateway does not forward this route. */
export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  try {
    const changes = await accountChanges(params.get("account") ?? "", params.get("have") ?? "");
    return Response.json(changes, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (error instanceof MediaPathError) return Response.json({ error: error.message }, { status: error.status });
    console.error("grabberX: could not read an account's changes.", error);
    return Response.json({ error: "The account couldn't be read." }, { status: 500 });
  }
}
