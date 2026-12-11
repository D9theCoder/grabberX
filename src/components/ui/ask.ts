"use client";

/**
 * Where the last question came from. In Liquid Glass a confirmation appears beside the control that asked for it;
 * `askRef` only records that place on the dialog, and the CSS of each look decides whether to use it.
 */

let asked: DOMRect | null = null;

function remember(target: EventTarget | null) {
  if (!(target instanceof Element)) return;
  const control = target.closest("button, a, [role='menuitem'], [role='button'], input") ?? target;
  const rect = control.getBoundingClientRect();
  if (rect.width > 0 && rect.height > 0) asked = rect;
}

if (typeof document !== "undefined") {
  document.addEventListener("pointerdown", (event) => remember(event.target), true);
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Enter" || event.key === " " || event.key === "Delete") remember(document.activeElement);
    },
    true,
  );
}

const GAP = 10;
const EDGE = 12;

/** Ref for a confirmation's box: below the control if there is room, otherwise above, never off the window. */
export function askRef(box: HTMLElement | null): void {
  if (!box || !asked) return;
  const { offsetWidth: width, offsetHeight: height } = box;
  const middle = asked.left + asked.width / 2;
  // The window's width without its scrollbar.
  const room = document.documentElement.clientWidth;
  const left = Math.max(EDGE, Math.min(middle - width / 2, room - width - EDGE));
  const below = asked.bottom + GAP + height <= window.innerHeight - EDGE;
  const wanted = below ? asked.bottom + GAP : asked.top - GAP - height;
  const top = Math.max(EDGE, Math.min(wanted, window.innerHeight - height - EDGE));
  box.style.setProperty("--ask-left", `${left}px`);
  box.style.setProperty("--ask-top", `${top}px`);
  box.style.setProperty("--ask-translate", "none");
  box.style.setProperty("--ask-origin", `${middle - left}px ${below ? 0 : height}px`);
}
