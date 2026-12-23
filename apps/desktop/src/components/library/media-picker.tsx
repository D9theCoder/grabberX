"use client";

import { useRef, useState } from "react";
import type { DragEvent } from "react";
import { PhotosIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";
import { OWN_FILE_TYPES } from "@grabberx/shared/lib/own-files";
import { canAdd } from "@grabberx/shared/lib/own-upload";

/** The files in what was dropped, looking into folders too. */
async function filesOf(items: DataTransferItemList): Promise<File[]> {
  // Read before the first wait: the list is emptied once the event is over.
  const entries = [...items].map((item) => item.webkitGetAsEntry()).filter((entry) => entry !== null);
  const files: File[] = [];
  const read = async (entry: FileSystemEntry): Promise<void> => {
    if (entry.isFile) {
      files.push(await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject)));
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // It answers a hundred at a time, and then nothing.
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (batch.length === 0) return;
      for (const child of batch) await read(child);
    }
  };
  for (const entry of entries) await read(entry).catch(() => undefined);
  return files;
}

const keyOf = (file: File) => `${file.webkitRelativePath || file.name}\0${file.size}\0${file.lastModified}`;

/** Photos and videos to add: chosen one by one, a whole folder of them, or dropped here. */
export function MediaPicker({ files, disabled = false, onChange }: { files: readonly File[]; disabled?: boolean; onChange: (files: File[]) => void }) {
  const choose = useRef<HTMLInputElement>(null);
  const chooseFolder = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [left, setLeft] = useState(0);
  const bytes = files.reduce((sum, file) => sum + file.size, 0);

  function add(found: readonly File[]) {
    const known = new Set(files.map(keyOf));
    const fitting = found.filter(canAdd);
    setLeft(found.length - fitting.length);
    onChange([...files, ...fitting.filter((file) => !known.has(keyOf(file)))]);
  }

  async function drop(event: DragEvent) {
    event.preventDefault();
    setOver(false);
    if (!disabled) add(await filesOf(event.dataTransfer.items));
  }

  const picked = (input: HTMLInputElement) => {
    add([...(input.files ?? [])]);
    // The same file can be chosen again after Clear.
    input.value = "";
  };

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-label text-ink">Photos and videos</span>
      <div
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => void drop(event)}
        className={cn("flex min-h-28 flex-col items-center justify-center gap-2.5 rounded-lg border border-dashed px-3 py-4 text-center", over ? "border-link bg-fill" : "border-line-strong bg-sunken")}
      >
        <p role="status" className="m-0 flex items-center gap-2 text-label tabular-nums">
          <PhotosIcon className="size-4.5 flex-none text-ink-2" />
          {files.length === 0 ? "Drop files or a folder here" : `${formatCount(files.length)} ${files.length === 1 ? "file" : "files"}, ${formatBytes(bytes)}`}
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button size="sm" disabled={disabled} onClick={() => choose.current?.click()}>
            Choose files
          </Button>
          <Button size="sm" disabled={disabled} onClick={() => chooseFolder.current?.click()}>
            Choose folder
          </Button>
          <Button size="sm" variant="ghost" disabled={disabled || files.length === 0} onClick={() => onChange([])}>
            Clear
          </Button>
        </div>
        <input ref={choose} type="file" multiple accept={OWN_FILE_TYPES} aria-label="Photos and videos" hidden onChange={(event) => picked(event.currentTarget)} />
        <input
          ref={(input) => {
            chooseFolder.current = input;
            // React has no prop for it in its types.
            input?.setAttribute("webkitdirectory", "");
          }}
          type="file"
          multiple
          aria-label="Folder of photos and videos"
          hidden
          onChange={(event) => picked(event.currentTarget)}
        />
      </div>
      <p className="m-0 min-h-4 text-small text-ink-2">
        {left > 0 ? `${formatCount(left)} ${left === 1 ? "file isn't a photo or video" : "files aren't photos or videos"} grabberX can show.` : "They are copied. Your originals stay where they are."}
      </p>
    </div>
  );
}
