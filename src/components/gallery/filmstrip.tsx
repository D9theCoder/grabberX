"use client";

import { useEffect, useRef, useState } from "react";
import type { ViewerFile } from "@/components/gallery/sections";
import { mediaUrl, versionOf } from "@/components/gallery/thumbnail";
import { PlayIcon } from "@/components/icons";
import { cn } from "@/lib/cn";

const HEIGHT = 56;
const NEARBY = 15;

function Frame({ file }: { file: ViewerFile }) {
  const [missing, setMissing] = useState(false);
  if (missing) return <PlayIcon className="m-auto size-4" />;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- the cached thumbnail from our own route
    <img
      src={mediaUrl(file.account, "", file.item.path, 480, versionOf(file.item))}
      alt=""
      decoding="async"
      draggable={false}
      onError={() => setMissing(true)}
      className="size-full object-cover"
    />
  );
}

/** The files around the current one: close together inside a post, further apart between posts. */
export function Filmstrip({
  files,
  index,
  dimensions,
  onPick,
}: {
  files: readonly ViewerFile[];
  index: number;
  dimensions: Record<string, [number, number]>;
  onPick: (index: number) => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const from = Math.max(0, index - NEARBY);
  const shown = files.slice(from, index + NEARBY + 1);
  const currentId = files[index]?.id;

  useEffect(() => {
    const element = strip.current;
    const current = element?.querySelector<HTMLElement>('[aria-current="true"]');
    if (element && current) {
      element.scrollLeft = current.offsetLeft - (element.clientWidth - current.offsetWidth) / 2;
    }
  }, [currentId, dimensions]);

  return (
    <div ref={strip} role="group" aria-label="Nearby files" className="relative flex-none overflow-hidden px-4 py-2">
      <div className="mx-auto flex w-max">
        {shown.map((file, offset) => {
          const position = from + offset;
          const size = dimensions[file.id];
          const aspect = size ? size[0] / size[1] : file.item.kind === "video" ? 16 / 9 : 3 / 2;
          const previous = shown[offset - 1];
          const samePost = previous?.account === file.account && previous.postKey === file.postKey;
          return (
            <button
              key={file.id}
              type="button"
              aria-label={`File ${position + 1}: ${file.item.name}`}
              aria-current={position === index ? "true" : undefined}
              onClick={() => onPick(position)}
              style={{
                height: HEIGHT,
                width: Math.round(Math.min(120, Math.max(32, HEIGHT * aspect))),
                marginLeft: offset === 0 ? 0 : samePost ? 2 : 12,
              }}
              className={cn(
                "flex flex-none overflow-hidden rounded-sm p-0 transition-opacity duration-120",
                position === index ? "opacity-100 outline-2 outline-on-stage" : "opacity-55 hover:opacity-100",
              )}
            >
              <Frame file={file} />
            </button>
          );
        })}
      </div>
    </div>
  );
}
