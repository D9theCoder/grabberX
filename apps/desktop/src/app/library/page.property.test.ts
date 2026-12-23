import { isValidElement } from "react";
import type { ReactElement, ReactNode } from "react";
import { vi } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";

const library = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock("@/app/library/library-data", () => ({ loadLibraryRows: async () => library.rows }));
vi.mock("@/app/library/actions", () => ({ updateCheckState: async () => ({}) }));
vi.mock("@/server/gallery-state", () => ({ albumSummaries: async () => [] }));
vi.mock("@/server/page-version", () => ({ pageVersion: async () => "1" }));
vi.mock("@/server/setup", () => ({ requireSetup: async () => undefined }));

const { default: LibraryPage } = await import("./page");
const { NewFolderHost } = await import("@/components/library/own-files-dialogs");

type Parent = ReactElement<{ children?: ReactNode }>;

/** Where an element is, as React tells one drawing's elements from the next: by kind, key and place under each parent. */
function placeOf(node: ReactNode, wanted: unknown): string | null {
  if (!isValidElement(node)) return null;
  const { type, key, props } = node as Parent;
  const own = `${typeof type === "string" ? type : ((type as { name?: string }).name ?? "?")}:${key}`;
  if (type === wanted) return own;
  for (const [at, child] of [props.children].flat().entries()) {
    const found = placeOf(child, wanted);
    if (found) return `${own}/${at}/${found}`;
  }
  return null;
}

holds("New folder stays where it is while accounts come and go, the first and the last too", [fc.array(fc.nat(3), { minLength: 2, maxLength: 6 })], async (counts) => {
  const places = new Set<string | null>();
  for (const count of [0, ...counts]) {
    library.rows = Array.from({ length: count }, (_, at) => ({ entry: { folder: `a${at}` } }));
    places.add(placeOf(await LibraryPage({ searchParams: Promise.resolve({}), params: Promise.resolve({}) }), NewFolderHost));
  }
  return places.size === 1 && !places.has(null);
}, { runs: 30 });
