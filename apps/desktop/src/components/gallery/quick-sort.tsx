"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { changeAlbumAction, newPostsAction, setFavoriteAction } from "@/app/library/gallery-actions";
import { BackLink } from "@/components/back-link";
import { AddToAlbumDialog } from "@/components/gallery/album-dialogs";
import { ConfirmDelete, deleteBody } from "@/components/gallery/confirm-delete";
import { deleteSelection } from "@/components/gallery/file-actions";
import { TrashIcon } from "@/components/gallery/gallery-icons";
import { useSeenPosts } from "@/components/gallery/new-feed";
import { mediaUrl, versionOf, viewUrl } from "@/components/gallery/thumbnail";
import { undoDeletion } from "@/components/gallery/undo-bar";
import { VideoControls } from "@/components/gallery/video-controls";
import { togglePlayback, useAutoplay, useVideoPrefs, useVideoSettings } from "@/components/gallery/video-hooks";
import { warmImage } from "@/components/gallery/warm";
import { BackIcon, CheckIcon, StackIcon, StarIcon } from "@/components/icons";
import { useGlass, useShadcn } from "@/components/look-provider";
import { Button } from "@/components/ui/button";
import { GlassBar } from "@/components/ui/glass";
import { cn } from "@/lib/cn";
import { fileIdOf, tilesOfGroups, timeSections, viewerFiles } from "@grabberx/shared/gallery/sections";
import type { ViewerFile } from "@grabberx/shared/gallery/sections";
import { settledPosts, tally } from "@grabberx/shared/gallery/triage";
import type { Decision } from "@grabberx/shared/gallery/triage";
import { DEFAULT_SPEED } from "@grabberx/shared/gallery/video-player";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";
import type { AlbumPost } from "@grabberx/shared/lib/albums";
import type { FavoriteGroup } from "@grabberx/shared/lib/gallery";
import type { NewPosts } from "@/server/gallery-media";

/** More files are read while this many are still to come. */
const READ_AHEAD = 40;

const filesOf = (groups: readonly FavoriteGroup[]): ViewerFile[] => viewerFiles(timeSections(tilesOfGroups(groups), Date.now()));

/** One file at a time, each kept, starred, put in an album or deleted with one key. */
export function QuickSort({ first, account }: { first: NewPosts; account?: string }) {
  const [files, setFiles] = useState(() => filesOf(first.groups));
  const [next, setNext] = useState(first.next);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [starred, setStarred] = useState<ReadonlySet<string>>(() => new Set(first.favorites));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [asking, setAsking] = useState(false);
  const [albumFor, setAlbumFor] = useState<AlbumPost[] | null>(null);
  const loading = useRef(false);
  const { see } = useSeenPosts();
  const glass = useGlass();
  const shadcn = useShadcn();

  const at = decisions.length;
  const file = files[at];
  const back = account === undefined ? { href: "/new", label: "New" } : { href: `/library/${encodeURIComponent(account)}`, label: account };

  useEffect(() => {
    if (next === null || loading.current || files.length - at > READ_AHEAD) return;
    loading.current = true;
    void newPostsAction(next)
      .catch(() => null)
      .then((page) => {
        loading.current = false;
        if (!page) return;
        setFiles((before) => [...before, ...filesOf(page.groups)]);
        setStarred((before) => new Set([...before, ...page.favorites]));
        setNext(page.next);
      });
  }, [next, files.length, at]);

  // The next photos are decoded before they are needed.
  useEffect(() => {
    for (const { account: owner, item } of files.slice(at + 1, at + 4)) if (item.kind === "image") warmImage(viewUrl(owner, item));
  }, [files, at]);

  // A post is told of once it can't be undone any more, and what is left when the page goes.
  const settled = useRef({ files, decided: at });
  const told = useRef(new Set<string>());
  useEffect(() => {
    settled.current = { files, decided: at };
    const fresh = settledPosts(files, at).map(({ account: owner, keys }) => ({ account: owner, keys: keys.filter((key) => !told.current.has(fileIdOf(owner, key))) })).filter(({ keys }) => keys.length > 0);
    for (const { account: owner, keys } of fresh) for (const key of keys) told.current.add(fileIdOf(owner, key));
    if (fresh.length > 0) see(fresh);
  }, [files, at, see]);
  useEffect(() => {
    const leave = () => see(settledPosts(settled.current.files, settled.current.decided, 0));
    window.addEventListener("pagehide", leave, { capture: true });
    return () => {
      window.removeEventListener("pagehide", leave, { capture: true });
      leave();
    };
  }, [see]);

  const decide = useCallback((decision: Decision, said = "") => {
    setMessage(said);
    setDecisions((before) => [...before, decision]);
  }, []);

  async function star() {
    if (!file) return;
    const id = fileIdOf(file.account, file.postKey);
    const had = starred.has(id);
    if (!had) {
      const result = await setFavoriteAction(file.account, [file.postKey], true).catch(() => null);
      if (!result?.ok) return setMessage(result?.error ?? "Favorites couldn't be saved.");
      setStarred((before) => new Set(before).add(id));
    }
    decide({ verdict: "favorite", starred: had });
  }

  async function remove() {
    if (!file) return;
    const outcome = await deleteSelection(file.account, [file.item.path]).catch(() => null);
    setAsking(false);
    if (!outcome || outcome.deleted.length === 0) return setMessage(outcome?.error ?? "Deleting didn't work.");
    decide({ verdict: "delete" });
  }

  async function undo() {
    const last = decisions.at(-1);
    const was = files[at - 1];
    if (!last || !was) return;
    const id = fileIdOf(was.account, was.postKey);
    if (last.verdict === "delete") {
      const { restored, text } = await undoDeletion({ text: "", files: [{ account: was.account, path: was.item.path, id: was.id }] }).catch(() => ({ restored: new Set<string>(), text: "The file couldn't be brought back. Restore it from the Recycle Bin." }));
      if (!restored.has(was.id)) return setMessage(text);
    }
    if (last.verdict === "favorite" && !last.starred) {
      const result = await setFavoriteAction(was.account, [was.postKey], false).catch(() => null);
      if (!result?.ok) return setMessage(result?.error ?? "Favorites couldn't be saved.");
      setStarred((before) => new Set([...before].filter((each) => each !== id)));
    }
    if (last.verdict === "album" && last.album !== undefined) {
      const result = await changeAlbumAction(last.album, [{ account: was.account, key: was.postKey }], false).catch(() => null);
      if (!result?.ok) return setMessage(result?.error ?? "The album couldn't be changed.");
    }
    setMessage("");
    setDecisions((before) => before.slice(0, -1));
  }

  /** One at a time: a second key while a file is being deleted would decide about the next one unseen. */
  async function once(work: () => Promise<void> | void) {
    if (busy) return;
    setBusy(true);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  }

  const act = {
    keep: () => file && void once(() => decide({ verdict: "keep" })),
    favorite: () => void once(star),
    album: () => file && setAlbumFor([{ account: file.account, key: file.postKey }]),
    // Without a Recycle Bin a delete is for good, so it asks first, as everywhere.
    remove: () => file && (window.gatherShell ? void once(remove) : setAsking(true)),
    undo: () => void once(undo),
  };
  const keys = useRef(act);
  useEffect(() => {
    keys.current = act;
  });
  const blocked = asking || albumFor !== null;
  useEffect(() => {
    if (blocked) return;
    function onKey(event: KeyboardEvent) {
      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
      const target = event.target as HTMLElement;
      if (target.closest("input, textarea, select, [role=slider], [role=menu], [role=dialog]")) return;
      const key = event.key.toLowerCase();
      const run =
        key === "k" || key === "arrowright" ? keys.current.keep
        : key === "f" || key === "arrowup" ? keys.current.favorite
        : key === "a" ? keys.current.album
        : key === "d" || key === "delete" ? keys.current.remove
        : key === "z" || key === "arrowleft" || key === "backspace" ? keys.current.undo
        : null;
      if (!run) return;
      event.preventDefault();
      run();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [blocked]);

  const total = account === undefined ? Math.max(files.length, first.total) : files.length;
  const done = tally(decisions);
  const isStarred = file !== undefined && starred.has(fileIdOf(file.account, file.postKey));

  return (
    <main className="flex h-[calc(100dvh-5rem)] min-h-105 flex-col gap-3 px-5 pt-6 pb-4 sm:px-7 md:h-dvh glass:pt-3.5 glass:max-md:h-[calc(100dvh-5.5rem)]">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-1">
        <GlassBar>
          <BackLink {...back} className="self-center" />
        </GlassBar>
        <h1 className="m-0 text-display">Quick sort</h1>
        <p className="m-0 min-w-0 flex-1 truncate pb-0.5 text-ink-2 tabular-nums">{file ? `${formatCount(at + 1)} of ${next === null ? formatCount(files.length) : `about ${formatCount(total)}`}` : done}</p>
      </div>

      {file ? (
        <>
          <Stage key={file.id} file={file} rounded={glass ? "rounded-[22px]" : shadcn ? "rounded-xl" : "rounded-lg"} />
          <div className="flex flex-none flex-wrap items-center gap-x-4 gap-y-1">
            <p className="m-0 min-w-0 flex-1 truncate text-small text-ink-2 tabular-nums">
              <Link href={`/library/${encodeURIComponent(file.account)}?file=${encodeURIComponent(file.item.path)}`} className="text-ink hover:underline">
                {file.account}
              </Link>
              {` · ${formatBytes(file.item.size)}${file.parts > 1 ? ` · ${file.part + 1} of ${file.parts} in this post` : ""}`}
            </p>
            {/* Its line is kept, so the picture never changes size when something is said. */}
            <p role="status" className="m-0 min-h-[1lh] max-w-full truncate text-small text-ink-2 tabular-nums">
              {message || done}
            </p>
          </div>
        </>
      ) : (
        <div className="flex flex-1 flex-col items-start gap-3">
          <p className="m-0 text-body text-ink-2">
            {next !== null ? "Reading more posts…" : at === 0 ? "Nothing new to sort. Posts that your updates bring in show up here." : "That was the last one."}
          </p>
          <p role="status" className="m-0 min-h-[1lh] text-small text-ink-2">{message}</p>
        </div>
      )}

      <div role="group" aria-label="What to do with this file" className="flex flex-none flex-wrap items-center justify-center gap-2 pb-1">
        <GlassBar>
          <Choice label="Undo" keys="Z" icon={<BackIcon />} disabled={at === 0 || busy} onClick={act.undo} />
          <Choice label="Delete" keys="D" icon={<TrashIcon />} danger disabled={!file || busy} onClick={act.remove} />
          <Choice label="Album" keys="A" icon={<StackIcon />} disabled={!file || busy} onClick={act.album} />
          <Choice label="Favorite" keys="F" icon={<StarIcon fill={isStarred ? "currentColor" : "none"} />} disabled={!file || busy} onClick={act.favorite} />
          <Choice label="Keep" keys="K" icon={<CheckIcon />} primary disabled={!file || busy} onClick={act.keep} />
        </GlassBar>
      </div>

      <AddToAlbumDialog
        posts={albumFor}
        onDone={(said, album) => {
          setAlbumFor(null);
          if (said) decide({ verdict: "album", ...(album ? { album } : {}) }, said);
        }}
      />
      <ConfirmDelete
        open={asking}
        title={file ? `Delete ${file.item.name}?` : ""}
        body={deleteBody(1, false)}
        busy={busy}
        tone="page"
        onCancel={() => setAsking(false)}
        onConfirm={() => void once(remove)}
      />
    </main>
  );
}

/** A choice with its key. Words stay in every look: these buttons decide about files, and an icon alone can be mistaken. */
function Choice({ label, keys, icon, primary, danger, disabled, onClick }: { label: string; keys: string; icon: ReactNode; primary?: boolean; danger?: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <Button
      variant={primary ? "primary" : danger ? "danger" : "secondary"}
      disabled={disabled}
      aria-keyshortcuts={keys}
      title={`${label} (${keys})`}
      onClick={(event) => {
        // Space and Enter belong to the video and the next choice, not to the button pressed last.
        event.currentTarget.blur();
        onClick();
      }}
    >
      <span className="flex items-center gap-1.5 [&_svg]:size-4">
        {icon}
        {label}
      </span>
    </Button>
  );
}

function Stage({ file, rounded }: { file: ViewerFile; rounded: string }) {
  const { account, item } = file;
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const [failed, setFailed] = useState(false);
  const [speed, setSpeed] = useState(DEFAULT_SPEED);
  const [loop, setLoop] = useState(true);
  const prefs = useVideoPrefs();
  useVideoSettings(video, useMemo(() => ({ speed, volume: prefs.volume, muted: prefs.muted }), [speed, prefs.volume, prefs.muted]));
  useAutoplay(video, true);
  useEffect(() => {
    if (!video) return;
    function onKey(event: KeyboardEvent) {
      if (event.key !== " " || (event.target as HTMLElement).closest("button, input, [role=slider], [role=dialog]")) return;
      event.preventDefault();
      togglePlayback(video);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [video]);
  const thumb = mediaUrl(account, "", item.path, 480, versionOf(item));

  return (
    <div className={cn("relative flex min-h-0 flex-1 flex-col overflow-hidden bg-stage text-on-stage", rounded)}>
      <div className="relative min-h-0 flex-1">
        {failed ? (
          <p className="absolute inset-0 m-0 flex items-center justify-center p-6 text-center">This file can&apos;t be shown here.</p>
        ) : item.kind === "image" ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element -- our own route */}
            <img src={thumb} alt="" className="absolute inset-0 size-full object-contain" />
            {/* eslint-disable-next-line @next/next/no-img-element -- our own route */}
            <img src={viewUrl(account, item)} alt={item.name} onError={() => setFailed(true)} className="absolute inset-0 size-full object-contain" />
          </>
        ) : (
          <video
            ref={setVideo}
            src={mediaUrl(account, "", item.path)}
            poster={thumb}
            playsInline
            loop={loop}
            onClick={() => togglePlayback(video)}
            onError={() => setFailed(true)}
            className="absolute inset-0 size-full object-contain"
          >
            <track kind="captions" />
          </video>
        )}
      </div>
      {item.kind === "video" && !failed ? (
        <VideoControls
          video={video}
          prefs={prefs}
          smooth="unavailable"
          onAlgorithm={ignore}
          speed={speed}
          onSpeedChange={setSpeed}
          loop={loop}
          onLoop={() => setLoop((on) => !on)}
          onSkip={(delta) => {
            if (video) video.currentTime = Math.max(0, Math.min(video.duration || 0, video.currentTime + delta));
          }}
          fullscreen={false}
          onPanel={ignore}
        />
      ) : null}
    </div>
  );
}

function ignore() {}
