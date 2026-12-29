"use server";

import type { SimilarProgress } from "@grabberx/shared/lib/similar";
import { similarProgress } from "@/server/similar";

export async function similarProgressAction(): Promise<SimilarProgress> {
  return similarProgress();
}
