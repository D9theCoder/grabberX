"use client";

/**
 * Refraction for Liquid Glass: an SVG displacement map the size of one element, so what is behind its rim bends
 * inward the way it would through the edge of a lens. Chromium accepts an SVG filter in `backdrop-filter`; the CSS
 * reads it from `--lens` and works without it. Only for small controls: the map is rebuilt when the size changes.
 */

const SVG = "http://www.w3.org/2000/svg";
/** How far in from the edge the glass is curved. */
const BEZEL = 16;
/** The largest bend, in pixels, at the very edge. */
const BEND = 18;

let defs: SVGSVGElement | null = null;
const filters = new Map<string, string>();

/** Red and green hold the horizontal and vertical offset; 128 means none. */
function displacementMap(width: number, height: number, radius: number): string {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return "";
  const image = context.createImageData(width, height);
  const bezel = Math.min(BEZEL, height / 2, width / 2);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // The nearest point of the rounded rectangle's inner skeleton gives both the depth and the direction.
      const cx = Math.min(Math.max(x + 0.5, radius), width - radius);
      const cy = Math.min(Math.max(y + 0.5, radius), height - radius);
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const corner = Math.hypot(dx, dy);
      let depth: number;
      let nx = 0;
      let ny = 0;
      if (dx !== 0 && dy !== 0) {
        depth = radius - corner;
        nx = dx / corner;
        ny = dy / corner;
      } else {
        const left = x + 0.5;
        const right = width - left;
        const top = y + 0.5;
        const bottom = height - top;
        depth = Math.min(left, right, top, bottom);
        if (depth === left) nx = -1;
        else if (depth === right) nx = 1;
        else if (depth === top) ny = -1;
        else ny = 1;
      }
      const bend = depth >= bezel || depth < 0 ? 0 : (1 - depth / bezel) ** 2;
      const at = (y * width + x) * 4;
      image.data[at] = 128 - nx * bend * 127;
      image.data[at + 1] = 128 - ny * bend * 127;
      image.data[at + 2] = 128;
      image.data[at + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
  return canvas.toDataURL();
}

function filterFor(width: number, height: number, radius: number): string {
  const key = `${width}x${height}x${radius}`;
  const known = filters.get(key);
  if (known) return known;
  if (!defs?.isConnected) {
    defs = document.createElementNS(SVG, "svg");
    defs.setAttribute("aria-hidden", "true");
    defs.style.cssText = "position:absolute;width:0;height:0";
    document.body.append(defs);
    filters.clear();
  }
  const id = `gx-lens-${key}`;
  const filter = document.createElementNS(SVG, "filter");
  filter.id = id;
  for (const [name, value] of Object.entries({ x: "0", y: "0", width: String(width), height: String(height), filterUnits: "userSpaceOnUse", "color-interpolation-filters": "sRGB" })) {
    filter.setAttribute(name, value);
  }
  const map = document.createElementNS(SVG, "feImage");
  for (const [name, value] of Object.entries({ href: displacementMap(width, height, radius), x: "0", y: "0", width: String(width), height: String(height), result: "map" })) {
    map.setAttribute(name, value);
  }
  const bend = document.createElementNS(SVG, "feDisplacementMap");
  for (const [name, value] of Object.entries({ in: "SourceGraphic", in2: "map", scale: String(BEND * 2), xChannelSelector: "R", yChannelSelector: "G" })) {
    bend.setAttribute(name, value);
  }
  filter.append(map, bend);
  defs.append(filter);
  const url = `url(#${id})`;
  filters.set(key, url);
  return url;
}

/** A ref for an element that should refract in Liquid Glass. Does nothing in Classic. */
export function lensRef(element: HTMLElement | null): (() => void) | undefined {
  if (!element) return;
  const root = document.documentElement;
  const update = () => {
    if (root.dataset.look !== "glass") return;
    const width = Math.round(element.offsetWidth);
    const height = Math.round(element.offsetHeight);
    // Wider than this and the map costs more than the bend shows.
    if (width < 24 || height < 24 || width > 1200 || height > 200) {
      element.style.removeProperty("--lens");
      return;
    }
    const radius = Math.min(parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0, height / 2, width / 2);
    element.style.setProperty("--lens", filterFor(width, height, Math.round(radius)));
  };
  const resized = new ResizeObserver(update);
  resized.observe(element, { box: "border-box" });
  const looked = new MutationObserver(update);
  looked.observe(root, { attributes: true, attributeFilter: ["data-look"] });
  return () => {
    resized.disconnect();
    looked.disconnect();
  };
}
