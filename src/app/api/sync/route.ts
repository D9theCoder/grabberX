import { parseSyncScope } from "@/lib/refresh";
import type { SyncScope } from "@/lib/refresh";
import { pageVersion } from "@/server/page-version";
import { runQueue } from "@/server/run-queue";
import { subscribeSync } from "@/server/sync-bus";

export const dynamic = "force-dynamic";

const FALLBACK_CHECK_MS = 10_000;
const BUSY_CHECK_MS = 2_000;
const HEARTBEAT_MS = 25_000;
const DEBOUNCE_MS = 120;

const encoder = new TextEncoder();

function streamResponse(request: Request, scope: SyncScope): Response {
  let cleanup: (() => void) | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let checking = false;
      let pending = false;
      let lastVersion: string | null = null;
      let debounceTimer: ReturnType<typeof setTimeout> | undefined;
      let safetyTimer: ReturnType<typeof setTimeout> | undefined;

      const send = (chunk: string) => {
        if (closed || request.signal.aborted) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          close();
        }
      };

      const scheduleSafety = (busy: boolean) => {
        clearTimeout(safetyTimer);
        if (closed) return;
        safetyTimer = setTimeout(() => {
          void check();
        }, busy ? BUSY_CHECK_MS : FALLBACK_CHECK_MS);
      };

      const check = async () => {
        if (closed) return;
        if (checking) {
          pending = true;
          return;
        }
        checking = true;
        clearTimeout(debounceTimer);
        debounceTimer = undefined;
        try {
          const version = await pageVersion(scope);
          const busy = runQueue.list().length > 0;
          if (!closed && version !== lastVersion) {
            lastVersion = version;
            send(`event: version\ndata: ${JSON.stringify({ version, busy })}\n\n`);
          }
          scheduleSafety(busy);
        } catch {
          scheduleSafety(false);
        } finally {
          checking = false;
          if (pending && !closed) {
            pending = false;
            void check();
          }
        }
      };

      const onSignal = () => {
        if (closed || debounceTimer !== undefined) return;
        debounceTimer = setTimeout(() => {
          debounceTimer = undefined;
          void check();
        }, DEBOUNCE_MS);
      };

      const unsubscribe = subscribeSync(onSignal);
      const heartbeat = setInterval(() => send(": ping\n\n"), HEARTBEAT_MS);

      const close = () => {
        if (closed) return;
        closed = true;
        clearTimeout(debounceTimer);
        clearTimeout(safetyTimer);
        clearInterval(heartbeat);
        unsubscribe();
        request.signal.removeEventListener("abort", close);
        if (!request.signal.aborted) {
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        }
      };

      cleanup = close;
      request.signal.addEventListener("abort", close, { once: true });
      void check();
    },
    cancel() {
      cleanup?.();
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store, no-transform",
      connection: "keep-alive",
    },
  });
}

/** Whether an open desktop page is still current. The phone gateway does not forward this route. */
export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const scope = parseSyncScope(url.searchParams.get("scope"));
  if (!scope) return new Response("Unknown scope.", { status: 400 });
  if (url.searchParams.get("stream") === "1") return streamResponse(request, scope);
  const version = await pageVersion(scope);
  return Response.json({ version, busy: runQueue.list().length > 0 }, { headers: { "cache-control": "no-store" } });
}
