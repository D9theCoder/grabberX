"use client";

/** Opens an account's folder in Explorer. Answers with why it couldn't, or null. */
export async function openAccountFolder(folder: string): Promise<string | null> {
  const failed = "Couldn't open the folder.";
  try {
    const response = await fetch("/api/open-folder", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ folder }),
    });
    const result = (await response.json()) as { ok: boolean; error?: string };
    return result.ok ? null : (result.error ?? failed);
  } catch {
    return failed;
  }
}
