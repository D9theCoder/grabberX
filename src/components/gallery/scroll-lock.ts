/**
 * Stops the page behind a full-screen layer from scrolling, and returns the undo. The padding stands in for the
 * scrollbar that goes away: without it the page reflows, and anything centred moves sideways by half its width.
 */
export function lockPageScroll(): () => void {
  const { body, documentElement } = document;
  const { overflow, paddingRight } = body.style;
  const scrollbar = window.innerWidth - documentElement.clientWidth;
  if (scrollbar > 0) body.style.paddingRight = `${scrollbar + parseFloat(getComputedStyle(body).paddingRight)}px`;
  body.style.overflow = "hidden";
  let locked = true;
  return () => {
    if (!locked) return;
    locked = false;
    body.style.overflow = overflow;
    body.style.paddingRight = paddingRight;
  };
}
