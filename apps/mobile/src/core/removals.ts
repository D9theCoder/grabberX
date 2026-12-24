/** Which of the files deleted on the PC this phone still has of its own, by their place in the PC's list. Windows' names have no case. */
export function heldAmong(ids: readonly string[], own: ReadonlyArray<{ folder: string; path: string }>): number[] {
  const here = new Set(own.map((file) => `${file.folder}/${file.path}`.toLowerCase()));
  return ids.flatMap((id, index) => (here.has(id.toLowerCase()) ? [index] : []));
}
