// Service worker for the grabberX mobile gallery (/m).
// Precaches the static shell, /m/offline HTML, and its /_next/static chunks so /m loads the offline
// client gallery when the PC is unreachable. API responses are never auto-cached here; explicit offline
// thumbnail/file caches are managed by the client sync engine under gather-m-offline-*.
const CACHE_NAME = "gather-m-shell-v3";
const OFFLINE_SHELL_URL = "/m/offline";
const FILES_CACHE = "gather-m-offline-files-v2";
// Copies made by earlier versions were lossier and are no longer read.
const LEGACY_FILES_CACHES = ["gather-m-offline-files-v1"];
const BACKGROUND_PREFIX = "gather-offline-";
const BACKGROUND_BATCH = 300;
const PRECACHE_URLS = ["/manifest.webmanifest", "/m-icons/icon-192.png", "/m-icons/icon-512.png"];
// Asked with HEAD, which this worker never answers from a cache, so only the PC can reply.
const REACH_URL = "/manifest.webmanifest";
const REACH_TIMEOUT_MS = 3000;

const OFFLINE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>grabberX gallery</title>
  <style>
    :root {
      color-scheme: light dark;
      --paper: #ffffff;
      --ink: #1d1d1f;
      --ink-2: #6e6e73;
      --primary: #0071e3;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --paper: #1c1c1e;
        --ink: #f5f5f7;
        --ink-2: #a1a1a6;
        --primary: #0a84ff;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100dvh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: max(1.5rem, env(safe-area-inset-top)) 1.5rem max(1.5rem, env(safe-area-inset-bottom));
      background: var(--paper);
      color: var(--ink);
      font-family: -apple-system, BlinkMacSystemFont, system-ui, "Segoe UI", Roboto, sans-serif;
      -webkit-tap-highlight-color: transparent;
    }
    main {
      width: 100%;
      max-width: 24rem;
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
    }
    h1 {
      margin: 0;
      font-size: 1.0625rem;
      line-height: 1.5rem;
      font-weight: 600;
    }
    p {
      margin: 0;
      font-size: 0.9375rem;
      line-height: 1.375rem;
      color: var(--ink-2);
    }
    button {
      margin-top: 0.25rem;
      align-self: flex-start;
      min-height: 2.75rem;
      padding: 0 1rem;
      border: 0;
      border-radius: 0.625rem;
      background: var(--primary);
      color: #fff;
      font: inherit;
      font-size: 0.875rem;
      font-weight: 500;
      cursor: pointer;
    }
  </style>
</head>
<body>
  <main>
    <h1>Can&#x2019;t reach your PC</h1>
    <p>Check that grabberX is open on your PC with sharing turned on (Settings, Phones), and that this phone is on the same network.</p>
    <button type="button" id="retry">Try again</button>
  </main>
  <script>
    document.getElementById("retry").addEventListener("click", function () {
      window.location.reload();
    });
  </script>
</body>
</html>`;

function isStaticShellPath(pathname) {
  return (
    pathname === "/manifest.webmanifest" ||
    pathname.startsWith("/_next/static/") ||
    pathname.startsWith("/m-icons/")
  );
}

function extractStaticAssets(html) {
  const matches = html.match(/\/_next\/static\/[^"'\\<>\s)]+/g) || [];
  return [...new Set(matches)];
}

async function precacheOfflineShell(cache) {
  try {
    const response = await fetch(new Request(OFFLINE_SHELL_URL, { credentials: "same-origin", cache: "no-cache" }));
    if (!response || response.status !== 200) return false;
    const html = await response.clone().text();
    const assets = await Promise.allSettled(
      extractStaticAssets(html).map(async (assetPath) => {
        const req = new Request(assetPath, { credentials: "same-origin" });
        const existing = await cache.match(req);
        if (existing) return;
        const assetRes = await fetch(req);
        if (assetRes && assetRes.status === 200) {
          await cache.put(req, assetRes);
        }
      }),
    );
    // A page saved without its scripts never gets past "Loading", so the old one stays if the PC dropped out.
    if (assets.some((asset) => asset.status === "rejected")) return false;
    await cache.put(new Request(OFFLINE_SHELL_URL), response);
    return true;
  } catch {
    return false;
  }
}

function offlineFallbackResponse() {
  return new Response(OFFLINE_HTML, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

// A PC that is asleep, off or out of range doesn't refuse a connection, it just never answers, and a request waits
// for minutes. So a tiny request goes out beside the page. This rejects if that one gets no reply in time and never
// settles otherwise, so a page that is only slow to render still arrives.
function pcSilence() {
  return new Promise((_resolve, reject) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REACH_TIMEOUT_MS);
    fetch(REACH_URL, { method: "HEAD", cache: "no-store", signal: controller.signal })
      .catch(reject)
      .finally(() => clearTimeout(timer));
  });
}

function fetchFromPc(request) {
  return Promise.race([fetch(request), pcSilence()]);
}

async function savedShell() {
  try {
    const cache = await caches.open(CACHE_NAME);
    return await cache.match(OFFLINE_SHELL_URL, { ignoreSearch: true });
  } catch {
    // Storage can fail to open, on a full phone for one. The built-in page still works then.
    return undefined;
  }
}

// The saved gallery opens straight from the phone. Once running, it asks for a newer copy of itself.
async function openOfflineShell(request) {
  const shell = await savedShell();
  if (shell) return shell;
  try {
    return await fetchFromPc(request);
  } catch {
    return offlineFallbackResponse();
  }
}

async function openFromPc(request, url) {
  try {
    return await fetchFromPc(request);
  } catch {
    if (!(await savedShell())) return offlineFallbackResponse();
    const from = encodeURIComponent(url.pathname + url.search);
    return Response.redirect(new URL(`${OFFLINE_SHELL_URL}?offline=1&from=${from}`, self.location.origin).href, 302);
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(async (cache) => {
        await Promise.allSettled(PRECACHE_URLS.map((url) => cache.add(url)));
        await precacheOfflineShell(cache);
      })
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            // Remove older shell versions and old copy caches; keep the current thumbnail and copy caches.
            .filter(
              (key) => (key.startsWith("gather-m-shell-") && key !== CACHE_NAME) || LEGACY_FILES_CACHES.includes(key),
            )
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (!event.data) return;
  if (event.data.type === "CLEAR_CACHE") {
    event.waitUntil(
      caches
        .keys()
        .then((keys) => Promise.all(keys.filter((k) => k.startsWith("gather-m-")).map((k) => caches.delete(k)))),
    );
    return;
  }
  if (event.data.type === "PRECACHE_OFFLINE_SHELL") {
    event.waitUntil(caches.open(CACHE_NAME).then((cache) => precacheOfflineShell(cache)));
  }
});

// Moves what a finished Background Fetch downloaded into the files cache. The response is passed on as a stream,
// so a long video is never held in memory.
async function storeBackgroundCopies(registration) {
  const records = await registration.matchAll();
  const cache = await caches.open(FILES_CACHE);
  let stored = 0;
  for (const record of records) {
    try {
      const response = await record.responseReady;
      // A 202 means the PC has to make the copy again; its body is not the copy.
      if (!response || response.status !== 200) continue;
      await cache.put(record.request, response);
      stored += 1;
    } catch {
      // The request failed outright; the app asks for it again.
    }
  }
  return stored;
}

function copyPathOf(entry) {
  return "/m/api/offline/file?" + new URLSearchParams({ account: entry.account, path: entry.path, v: entry.v }).toString();
}

// With no page open nothing else can carry on, so a finished batch starts the next one itself: it asks the PC what is
// ready and not yet saved. It stops when nothing is ready; the app collects the rest the next time it opens.
async function startNextBackgroundBatch(registration) {
  const manager = registration.backgroundFetch;
  if (!manager) return false;
  try {
    const res = await fetch("/m/api/offline/plan", { credentials: "same-origin", cache: "no-store" });
    if (!res.ok) return false;
    const plan = await res.json();
    if (!plan || !plan.enabled || !Array.isArray(plan.entries)) return false;
    const cache = await caches.open(FILES_CACHE);
    let have = null;
    try {
      have = new Set((await cache.keys()).map((request) => {
        const url = new URL(request.url);
        return url.pathname + url.search;
      }));
    } catch {
      // Chromium rejects cache.keys() on very large caches ("Operation too large"); check per entry instead.
    }
    const batch = [];
    let bytes = 0;
    for (const entry of plan.entries) {
      if (entry.state !== "ready") continue;
      const path = copyPathOf(entry);
      if (have ? have.has(path) : (await cache.match(path)) !== undefined) continue;
      batch.push(path);
      bytes += entry.bytes || 0;
      if (batch.length >= BACKGROUND_BATCH) break;
    }
    if (batch.length === 0) return false;
    await manager.fetch(BACKGROUND_PREFIX + Date.now(), batch, {
      title: "Saving offline copies",
      icons: [{ src: "/m-icons/icon-192.png", sizes: "192x192", type: "image/png" }],
      downloadTotal: bytes,
    });
    return true;
  } catch {
    return false;
  }
}

async function finishBackgroundCopies(event, ok) {
  const stored = await storeBackgroundCopies(event.registration);
  // A batch that stored nothing is not followed by another, so a broken download cannot repeat forever.
  const chained = ok && stored > 0 ? await startNextBackgroundBatch(event.registration) : false;
  try {
    await event.updateUI({
      title: chained ? "Saving more offline copies" : ok ? "Offline copies saved" : "Some offline copies didn't download",
    });
  } catch {
    // The notification is already gone.
  }
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  for (const client of windows) client.postMessage({ type: "OFFLINE_BACKGROUND_DONE", ok, chained });
}

self.addEventListener("backgroundfetchsuccess", (event) => event.waitUntil(finishBackgroundCopies(event, true)));
self.addEventListener("backgroundfetchfail", (event) => event.waitUntil(finishBackgroundCopies(event, false)));
self.addEventListener("backgroundfetchclick", (event) => event.waitUntil(self.clients.openWindow("/m")));

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;

  // Never intercept or auto-cache media streams, zip downloads, or API routes in the SW.
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/m/api/")) return;

  if (isStaticShellPath(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response && response.status === 200) {
          void cache.put(request, response.clone());
        }
        return response;
      }),
    );
    return;
  }

  if (request.mode === "navigate" && (url.pathname === "/m" || url.pathname.startsWith("/m/"))) {
    event.respondWith(url.pathname === OFFLINE_SHELL_URL ? openOfflineShell(request) : openFromPc(request, url));
  }
});
