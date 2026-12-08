/**
 * Stops the page behind a full-screen layer from scrolling, and returns the undo. The space kept for the scrollbar
 * (globals.css) is given up so the layer reaches the window's edge, and the padding stands in for it: without that
 * the page reflows, and anything centred moves sideways by half its width.
 */
export function lockPageScroll(): () => void {
  const { body, documentElement } = document;
  const { overflow, paddingRight } = body.style;
  const { scrollbarGutter } = documentElement.style;
  // The laid-out width, not clientWidth: on a page too short to scroll, clientWidth counts the reserved space as page.
  const scrollbar = window.innerWidth - documentElement.getBoundingClientRect().width;
  if (scrollbar > 0) body.style.paddingRight = `${scrollbar + parseFloat(getComputedStyle(body).paddingRight)}px`;
  documentElement.style.scrollbarGutter = "auto";
  body.style.overflow = "hidden";
  let locked = true;
  return () => {
    if (!locked) return;
    locked = false;
    body.style.overflow = overflow;
    body.style.paddingRight = paddingRight;
    documentElement.style.scrollbarGutter = scrollbarGutter;
  };
}
