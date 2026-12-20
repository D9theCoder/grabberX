/**
 * A file name from the PC, made safe to put under a folder on this phone: only its last part, with nothing that could
 * climb out of the folder (`..`, a slash or backslash, NUL). The PC's own names never need this; a spoofed listing could.
 */
export function localFileName(name: string, fallback = "file"): string {
  const last = name.split(/[\\/]/).pop() ?? "";
  const clean = last.replace(/[\u0000-\u001f]/g, "").trim();
  return clean === "" || clean === "." || clean === ".." ? fallback : clean;
}
