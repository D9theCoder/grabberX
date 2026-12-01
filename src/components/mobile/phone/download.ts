import type { ViewerFile } from "@/components/gallery/sections";
import { originalUrl } from "@/components/mobile/phone/media";
import { formatCount } from "@/lib/format";

/** Why these files can't go into one zip; empty when they can. */
export function zipProblem(files: readonly { size: number }[], maxFiles: number, maxBytes: number): string {
  if (files.length > maxFiles) return `Choose ${formatCount(maxFiles)} files or fewer for one zip.`;
  if (files.reduce((sum, file) => sum + file.size, 0) > maxBytes) return "Those files are over 4 GB together. Choose fewer.";
  return "";
}

/**
 * One file downloads as itself; several come back as one zip, as on the desktop. The server writes nothing.
 * All of them belong to one account.
 */
export function startPhoneDownload(files: readonly Pick<ViewerFile, "account" | "item">[]): void {
  const first = files[0];
  if (!first) return;
  if (files.length === 1) {
    const link = document.createElement("a");
    link.href = `${originalUrl(first.account, first.item)}&download=1`;
    link.download = first.item.name;
    document.body.append(link);
    link.click();
    link.remove();
    return;
  }
  const form = document.createElement("form");
  form.method = "POST";
  form.action = "/api/media/zip";
  form.hidden = true;
  const add = (name: string, value: string) => {
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = name;
    input.value = value;
    form.append(input);
  };
  add("account", first.account);
  add("path", "");
  for (const file of files) add("name", file.item.path);
  document.body.append(form);
  form.submit();
  form.remove();
}
