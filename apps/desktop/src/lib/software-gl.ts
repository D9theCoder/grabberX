/** What browsers call the drivers that draw on the processor. */
const SOFTWARE = /swiftshader|basic render|llvmpipe|softpipe|software/i;

export const isSoftwareRenderer = (renderer: string): boolean => SOFTWARE.test(renderer);

/**
 * The context, or null when no graphics card is behind it (Remote Desktop, a virtual machine, hardware acceleration turned off, CI).
 * There the glass's shader takes the processor up to 20 seconds, in which the page stands still. `failIfMajorPerformanceCaveat`
 * is meant for this, but Chromium gives out a software context all the same.
 */
export function onGraphicsCard(gl: WebGL2RenderingContext | null): WebGL2RenderingContext | null {
  const info = gl?.getExtension("WEBGL_debug_renderer_info");
  return gl && info && isSoftwareRenderer(String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL))) ? null : gl;
}
