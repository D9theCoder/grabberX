/* eslint-disable @typescript-eslint/no-unused-vars */
// What grabberX asks a page it has opened in a browser window (ADR-43). The PC's window (electron/browse.cjs) and the
// phone's (PageActivity.kt) both run this file inside the page, so it can use nothing but the page itself.
function grabberxPage(want) {
  // A list that drops what is scrolled past would lose it, so each element is noted when it is seen.
  if (want === "note") {
    const seen = (window.__grabberx ??= new Set());
    const file = /\.(jpe?g|png|webp|gif|mp4|webm|mov|m4v)(\?|$)/i;
    for (const element of document.querySelectorAll("img, picture source, video, video source, a[href]")) {
      if (element.closest("header:not(article header), footer:not(article footer), nav, aside")) continue;
      if (element.tagName !== "A" && element.closest("a[href]") && file.test(element.closest("a[href]").href)) continue;
      if (element.tagName === "A" && !file.test(element.href)) continue;
      const copy = element.cloneNode(false);
      if (element.tagName === "IMG") {
        if (element.currentSrc) copy.setAttribute("src", element.currentSrc);
        if (element.naturalWidth) {
          copy.setAttribute("width", element.naturalWidth);
          copy.setAttribute("height", element.naturalHeight);
        }
      }
      const inPicture = element.tagName === "SOURCE" && element.parentElement.tagName === "PICTURE";
      seen.add(inPicture ? "<picture>" + copy.outerHTML + "<img></picture>" : copy.outerHTML);
    }
    return seen.size;
  }
  if (want === "state") {
    const check =
      /^(just a moment|attention required|checking your browser|verify you are human|one moment, please)/i.test(document.title) ||
      (!!document.querySelector("#challenge-form, #challenge-running, #challenge-stage, script[src*='/cdn-cgi/challenge-platform/h/']:not([src*='jsd'])") &&
        document.body.innerText.length < 1500);
    return { check, height: document.documentElement.scrollHeight, at: scrollY + innerHeight };
  }
  if (want === "scroll") {
    window.scrollBy(0, innerHeight * 0.9);
    return null;
  }
  // Asked of the page and of each frame in it: its player, started, or null when there is none.
  if (want === "player") {
    // A phone is narrower than a player on a PC. An advertisement is 300 wide at most on both.
    const large = ({ width, height }) => width >= Math.min(400, screen.width * 0.85) && height >= Math.min(220, screen.width * 0.4);
    if (!large({ width: innerWidth, height: innerHeight })) return null;
    const kinds = [[], [], []];
    for (const element of document.querySelectorAll("*")) {
      const name = `${element.localName} ${element.id} ${element.getAttribute("class") ?? ""}`;
      const kind = element.localName === "video" ? 0 : element.localName === "iframe" ? 1 : /player/i.test(name) ? 2 : -1;
      if (kind < 0) continue;
      const box = element.getBoundingClientRect();
      if (large(box) && (kind < 2 || box.height <= innerHeight * 1.2)) kinds[kind].push({ element, size: box.width * box.height });
    }
    const [videos, frames, named] = kinds.map((found) => found.sort((a, b) => b.size - a.size).map(({ element }) => element));
    const player = videos[0] ?? frames[0] ?? named[0];
    if (!player) return null;
    const list = performance.getEntriesByType("resource").find(({ name, contentType }) => /\.(m3u8|mpd)(\?|$)/i.test(name) || /mpegurl|dash\+xml/i.test(contentType ?? ""));
    player.scrollIntoView({ block: "center" });
    if (videos[0]?.paused) {
      videos[0].muted = true;
      videos[0].play().catch(() => {});
    }
    const box = player.getBoundingClientRect();
    return {
      url: location.href,
      list: list ? list.name : null,
      width: innerWidth,
      kind: videos[0] ? "video" : frames[0] ? "frame" : "element",
      playing: !!videos[0] && !videos[0].paused && videos[0].readyState > 2,
      files: videos.filter((video) => /^https?:/.test(video.currentSrc)).map((video) => ({ url: video.currentSrc, seconds: video.duration || 0 })),
      x: Math.round(box.x + box.width / 2),
      y: Math.round(box.y + box.height / 2),
    };
  }
  const next = document.querySelector("link[rel~=next][href], a[rel~=next][href]");
  return {
    url: location.href,
    title: document.title,
    next: next ? next.href : null,
    html: document.documentElement.outerHTML,
    seen: [...(window.__grabberx ?? [])].join("\n"),
  };
}
