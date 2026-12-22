"use client";

import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { AutoplayIcon, ExpandIcon, LoopIcon, pathIcon } from "@/components/gallery/gallery-icons";
import { formatDuration } from "@grabberx/shared/lib/post-info";
import { ToolbarButton } from "@/components/gallery/toolbar";
import type { ToolbarButtonProps } from "@/components/gallery/toolbar";
import { RangeSlider } from "@/components/liquid-glass/controls/RangeSlider";
import { GlassButtonGroup } from "@/components/liquid-glass/glass-button-group";
import { useGlass, useShadcn } from "@/components/look-provider";
import { ShadcnSlider } from "@/components/ui/shadcn";
import { togglePlayback, updateVideoPrefs, useBuffering, useCanFullscreen, useVideoPlayback, useVideoState } from "@/components/gallery/video-hooks";
import type { SkipFlashState } from "@/components/gallery/video-hooks";
import { DEFAULT_SPEED, formatSpeed, PLAYBACK_SPEEDS, SKIP_SECONDS, SPEED_PRESETS, speedIndex } from "@grabberx/shared/gallery/video-player";
import type { VideoPrefs } from "@grabberx/shared/gallery/video-player";
import type { SmoothState } from "@/components/gallery/use-smooth-video";
import { chooseSmoothAction, getSmoothChoiceAction } from "@/app/settings/smooth-actions";
import type { SmoothChoice } from "@/app/settings/smooth-actions";
import { MotionMenu } from "@/components/gallery/motion-menu";
import { PlayIcon, SmoothIcon } from "@/components/icons";
import { Spinner } from "@/components/ui/button";
import { cn } from "@/lib/cn";

const PauseIcon = pathIcon("M8 5v14M16 5v14");
const VolumeIcon = pathIcon("M4 9v6h4l5 4V5L8 9zM16.5 9a4 4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11");
const MutedIcon = pathIcon("M4 9v6h4l5 4V5L8 9zM16.5 9.5l5 5M21.5 9.5l-5 5");
const LowVolumeIcon = pathIcon("M4 9v6h4l5 4V5L8 9zM16.5 9a4 4 0 0 1 0 6");
const ReplayIcon = pathIcon("M4 11a8 8 0 1 1 2.3 5.7M4 4v7h7");
const ShrinkIcon = pathIcon("M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5");
const UpIcon = pathIcon("m7 14 5-5 5 5");
const SkipArrowBack = pathIcon("M12 5a8 8 0 1 1-5.66 2.34M14.5 2.5 12 5l2.5 2.5");
const SkipArrowForward = pathIcon("M12 5a8 8 0 1 0 5.66 2.34M9.5 2.5 12 5 9.5 7.5");

function SkipIcon({ direction }: { direction: "back" | "forward" }) {
  const Arrow = direction === "back" ? SkipArrowBack : SkipArrowForward;
  return (
    <Arrow className="!size-6">
      <text x="12" y="16" textAnchor="middle" fontSize="8.5" fontWeight="600" fill="currentColor" stroke="none">
        {SKIP_SECONDS}
      </text>
    </Arrow>
  );
}

const SMOOTH_LABELS: Record<SmoothState | "unavailable", string> = {
  off: "Smooth motion",
  starting: "Smooth motion, starting",
  on: "Smooth motion",
  unneeded: "Smooth motion: this video is already smooth",
  failed: "Smooth motion couldn't run on this video",
  unprocessed: "Smooth motion: this video isn't processed yet",
  processing: "Smooth motion, processing",
  setup: "Smooth motion needs the AI engine",
  unavailable: "Smooth motion needs the file on this PC",
};

/** Seconds as the player writes them. */
const clock = (seconds: number) => formatDuration(seconds) || "0:00";

/** What lies over the picture is dark in either theme. Not see-through: text and a slider have to read on any video. */
const PANEL = {
  classic: "!rounded-[10px] border border-white/12 bg-[#2c2c2e] shadow-[0_14px_40px_rgb(0_0_0/0.55)]",
  glass: "!rounded-[20px] border border-white/12 bg-[#2c2c2e] shadow-[0_14px_40px_rgb(0_0_0/0.55)]",
  shadcn: "!rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10",
};

type Look = keyof typeof PANEL;

function useLookName(): Look {
  const glass = useGlass();
  const shadcn = useShadcn();
  return shadcn ? "shadcn" : glass ? "glass" : "classic";
}

/** The cue shown on the side a double tap skipped to. Place it inside the stage's positioned wrapper. */
export function SkipFlash({ flash }: { flash: SkipFlashState | null }) {
  if (!flash) return null;
  return (
    <div
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute inset-y-0 z-10 flex w-1/3 items-center justify-center",
        flash.side === "back" ? "left-0" : "right-0",
      )}
    >
      <span key={flash.id} className="motion-pop-in rounded-full bg-stage/70 px-4 py-2 text-label text-on-stage tabular-nums">
        {flash.side === "back" ? "−" : "+"}
        {flash.seconds}s
      </span>
    </div>
  );
}

/** Says that the picture stands still because more of the video is on its way. Inside the stage's positioned wrapper. */
export function Buffering({ video }: { video: HTMLVideoElement | null }) {
  if (!useBuffering(video)) return null;
  return (
    <div role="status" className="motion-fade-in pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
      <span className="flex size-14 items-center justify-center rounded-full bg-stage/70 text-on-stage">
        <Spinner className="size-6" />
        <span className="sr-only">Loading</span>
      </span>
    </div>
  );
}

export interface VideoControlsProps {
  video: HTMLVideoElement | null;
  prefs: VideoPrefs;
  /** What smooth motion is doing with this video. */
  smooth: SmoothState | "unavailable";
  /** Called after another algorithm or frame rate is saved, so the video is made again with it. */
  onAlgorithm: () => void;
  speed: number;
  onSpeedChange: (speed: number) => void;
  loop: boolean;
  onLoop: () => void;
  onSkip: (delta: number) => void;
  onFullscreen: () => void;
  fullscreen: boolean;
  /** Something the bar opened is up, so the bar must not hide under it. */
  onPanel: (open: boolean) => void;
  /** After a pointer drag on a slider, so the viewer can take focus back and keep its keyboard shortcuts. */
  onPointerDone?: () => void;
}

/**
 * The player's own control bar. It sits next to the stage, not inside it, so zooming the picture never scales
 * the controls, and fullscreen is always the viewer's (never the video's), so zoom keeps working there. The same bar is
 * used in and out of fullscreen, so whatever can be set for a video can be set in both. Each look lays it out its own way.
 */
export function VideoControls({
  video,
  prefs,
  smooth,
  onAlgorithm,
  speed,
  onSpeedChange,
  loop,
  onLoop,
  onSkip,
  onFullscreen,
  fullscreen,
  onPanel,
  onPointerDone,
}: VideoControlsProps) {
  const playback = useVideoPlayback(video);
  const canFullscreen = useCanFullscreen();
  const look = useLookName();
  const [speedOpen, setSpeedOpen] = useState(false);
  /** Kept after the motion menu closes, so it leaves with its rows still in it. */
  const [choice, setChoice] = useState<SmoothChoice | null>(null);
  const [picking, setPicking] = useState(false);
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  useEffect(() => onPanel(speedOpen || picking), [onPanel, speedOpen, picking]);

  async function pick(open: boolean) {
    if (!open) return setPicking(false);
    const result = await getSmoothChoiceAction();
    if (!result.ok) return;
    setChoice(result.data);
    setPicking(true);
  }

  async function choose(change: Partial<SmoothChoice>) {
    const result = await chooseSmoothAction(change);
    if (!result.ok) return;
    setChoice(result.data);
    onAlgorithm();
    // Picking one is asking for it.
    if (!prefs.smooth) updateVideoPrefs({ smooth: true });
  }
  const playable = video !== null && playback.duration > 0 && !playback.failed;
  const silent = prefs.muted || prefs.volume === 0;
  const glass = look === "glass";
  const play = playback.ended ? "Play again" : playback.paused ? "Play" : "Pause";

  const button = (label: string, icon: ReactNode, rest: Partial<ToolbarButtonProps>, className?: string) => (
    <ToolbarButton label={label} tip="top" {...rest} className={cn(ICON_BUTTON[look], className)}>
      {icon}
    </ToolbarButton>
  );
  const transport = {
    play: button(
      play,
      playback.ended ? <ReplayIcon /> : playback.paused ? <PlayIcon fill="currentColor" /> : <PauseIcon strokeWidth={look === "classic" ? 3.4 : 2.6} />,
      { shortcut: "Space", onClick: () => togglePlayback(video), disabled: !video || playback.failed },
      look === "classic" ? "!size-10 [&_svg]:!size-7" : "[&_svg]:!size-5",
    ),
    back: button(`Back ${SKIP_SECONDS} seconds`, <SkipIcon direction="back" />, { onClick: () => onSkip(-SKIP_SECONDS), disabled: !playable }),
    forward: button(`Forward ${SKIP_SECONDS} seconds`, <SkipIcon direction="forward" />, { onClick: () => onSkip(SKIP_SECONDS), disabled: !playable }),
  };
  const mute = button(silent ? "Unmute" : "Mute", silent ? <MutedIcon /> : prefs.volume < 0.5 ? <LowVolumeIcon /> : <VolumeIcon />, {
    onClick: () => updateVideoPrefs({ muted: !prefs.muted }),
  });
  const volume = (
    <Slider
      label="Volume"
      valueText={`${Math.round((prefs.muted ? 0 : prefs.volume) * 100)}%`}
      max={1}
      step={0.05}
      value={prefs.muted ? 0 : prefs.volume}
      onChange={(next) => updateVideoPrefs({ volume: next, muted: false })}
      onPointerDone={onPointerDone}
      className="w-20"
    />
  );
  const looping = button("Loop", <LoopIcon />, { pressed: loop, onClick: onLoop });
  const autoplay = button("Autoplay", <AutoplayIcon />, { pressed: prefs.autoplay, onClick: () => updateVideoPrefs({ autoplay: !prefs.autoplay }) });
  const motion = (
    <>
      {button(SMOOTH_LABELS[smooth], <SmoothIcon />, {
        pressed: prefs.smooth && smooth !== "unavailable",
        onClick: () => updateVideoPrefs({ smooth: !prefs.smooth }),
        disabled: smooth === "unavailable",
      })}
      <MotionMenu
        choice={choice}
        smooth={prefs.smooth}
        onSmooth={(on) => updateVideoPrefs({ smooth: on })}
        open={picking}
        onOpenChange={(open) => void pick(open)}
        onChoose={(change) => void choose(change)}
        container={bar}
        panel={PANEL[look]}
        clear={glass ? 14 : ABOVE_SEEK}
      >
        {button("Motion settings", <UpIcon />, { disabled: smooth === "unavailable", tip: picking ? "none" : "top" }, "!w-6")}
      </MotionMenu>
    </>
  );
  const speeds = (
    <SpeedControl look={look} speed={speed} open={speedOpen} onOpen={setSpeedOpen} onSpeedChange={onSpeedChange} onPointerDone={onPointerDone} />
  );
  const fill = canFullscreen
    ? button(fullscreen ? "Exit fullscreen" : "Fullscreen", fullscreen ? <ShrinkIcon /> : <ExpandIcon />, { shortcut: "F", onClick: onFullscreen })
    : null;
  const seek = <SeekBar look={look} video={video} failed={playback.failed} onPointerDone={onPointerDone} />;

  let content: ReactNode;
  if (glass) {
    content = (
      <div className="flex flex-wrap items-center justify-center gap-1.5 @4xl:flex-nowrap">
        {capsule("Playback", <>{transport.back}{transport.play}{transport.forward}</>)}
        <div className={cn("order-first flex h-11.5 min-w-0 basis-full items-center rounded-full px-4 @4xl:order-none @4xl:flex-1 @4xl:basis-0", CAPSULE)}>{seek}</div>
        <div className={cn("inline-flex h-11.5 items-center rounded-full", CAPSULE)}>
          {capsule("Sound", mute, BARE)}
          <div className="hidden pr-3.5 @xl:block">{volume}</div>
        </div>
        {capsule("When it ends", <>{looping}{autoplay}</>)}
        {capsule("Motion", motion)}
        {capsule("Speed", speeds)}
        {fill ? capsule("Screen", fill) : null}
      </div>
    );
  } else if (look === "shadcn") {
    content = (
      <>
        {seek}
        <div role="toolbar" aria-label="Playback" className="flex items-center gap-1">
          {transport.play}
          {transport.back}
          {transport.forward}
          <Clock video={video} />
          <Sound mute={mute} volume={volume} />
          <span className="flex-1" />
          {looping}
          {autoplay}
          <span className="flex items-center">{motion}</span>
          {speeds}
          {fill}
        </div>
      </>
    );
  } else {
    content = (
      <>
        {seek}
        <div role="toolbar" aria-label="Playback" className="flex items-center">
          <div className="flex flex-1 items-center gap-1">
            <Sound mute={mute} volume={volume} steady />
          </div>
          <div className="flex items-center gap-2">
            {transport.back}
            {transport.play}
            {transport.forward}
          </div>
          <div className="flex flex-1 items-center justify-end gap-1">
            {looping}
            {autoplay}
            <span className="flex items-center">{motion}</span>
            {speeds}
            {fill}
          </div>
        </div>
      </>
    );
  }

  return (
    <div ref={setBar} role="group" aria-label="Video controls" data-video-controls className={cn("@container relative text-on-stage", BAR[look](fullscreen))}>
      {content}
    </div>
  );
}

const ICON_BUTTON: Record<Look, string> = {
  classic: "!size-8 flex-none",
  glass: "!size-9 flex-none",
  shadcn: "flex-none",
};

/** Beside the stage Classic and shadcn are flush with it. Over a fullscreen video each has the ground it needs. */
const BAR: Record<Look, (fullscreen: boolean) => string> = {
  classic: (fullscreen) =>
    fullscreen ? "pointer-events-auto mx-auto w-full max-w-190 rounded-[14px] border border-on-stage/15 bg-stage/85 px-4 pt-2 pb-2 shadow-[0_14px_40px_rgb(0_0_0/0.45)]" : "px-4 pt-1 pb-1",
  glass: () => "",
  shadcn: () => "px-3 pb-2",
};

/**
 * Liquid Glass's clusters. The kit's clear glass pictures what is behind it and keeps that picture, so over a playing
 * video it would show a frame long gone, or draw the whole viewer again for every frame: these are plain see-through
 * capsules, dark enough for white on a white video and edged to be seen on a black one.
 */
const CAPSULE = "border border-white/15 bg-[#1c1c1e]/75";
const BARE = "!border-transparent !bg-transparent";

function capsule(label: string, children: ReactNode, className = "!border-white/15 !bg-[#1c1c1e]/75") {
  return (
    <GlassButtonGroup glass={false} material="clear" size="md" aria-label={label} className={cn("!text-white !shadow-none !backdrop-blur-none [&_button:hover]:bg-white/15", className)}>
      {children}
    </GlassButtonGroup>
  );
}

/** The volume comes out beside its button, into room nothing else uses. `steady` keeps it out where the bar is wide. */
function Sound({ mute, volume, steady }: { mute: ReactNode; volume: ReactNode; steady?: boolean }) {
  return (
    <div className="group/sound flex items-center">
      {mute}
      <div
        className={cn(
          "flex w-0 items-center overflow-hidden opacity-0 transition-[width,opacity] duration-150 ease-out motion-reduce:transition-none",
          "group-focus-within/sound:w-24 group-focus-within/sound:opacity-100 group-hover/sound:w-24 group-hover/sound:opacity-100",
          steady && "@3xl:w-24 @3xl:opacity-100",
        )}
      >
        <div className="px-2">{volume}</div>
      </div>
    </div>
  );
}

/** The time in words beside the buttons, as `0:42 / 2:01`. Its own component, as the only one there that ticks. */
function Clock({ video }: { video: HTMLVideoElement | null }) {
  const { time, duration } = useVideoState(video);
  return (
    <span className="px-2 text-small whitespace-nowrap tabular-nums">
      {clock(time)} <span className="text-muted-foreground">/ {clock(duration)}</span>
    </span>
  );
}

/** How far over its button a panel starts, to clear the scrubber above it. Liquid Glass has that beside the buttons. */
const ABOVE_SEEK = 36;

/** The speed now, on a button that opens every speed: the common ones a press away, all of them on a slider. */
function SpeedControl({
  look,
  speed,
  open,
  onOpen,
  onSpeedChange,
  onPointerDone,
}: {
  look: Look;
  speed: number;
  open: boolean;
  onOpen: (open: boolean) => void;
  onSpeedChange: (speed: number) => void;
  onPointerDone?: () => void;
}) {
  const root = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) onOpen(false);
    };
    window.addEventListener("pointerdown", outside, true);
    return () => window.removeEventListener("pointerdown", outside, true);
  }, [open, onOpen]);
  return (
    <span ref={root} className="relative inline-flex">
      <ToolbarButton
        label="Playback speed"
        tip={open ? "none" : "top"}
        pressed={open}
        onClick={() => onOpen(!open)}
        className={cn("flex-none", look === "classic" ? "!h-8 !w-12" : look === "glass" ? "!h-9 !w-13 !px-0" : "!w-13")}
      >
        {/* One width for every speed, so the buttons after it stay put. */}
        <span className="text-label font-semibold tabular-nums">{formatSpeed(speed)}</span>
      </ToolbarButton>
      {open ? (
        <div className={cn("motion-fade-in absolute right-0 bottom-full z-30 w-64 p-3 text-on-stage", PANEL[look])} style={{ marginBottom: look === "glass" ? 14 : ABOVE_SEEK }}>
          <div className="mb-1 flex items-baseline justify-between text-label">
            <span>Speed</span>
            <span className="font-semibold tabular-nums">{formatSpeed(speed)}</span>
          </div>
          <Slider
            label="Playback speed"
            valueText={formatSpeed(speed)}
            title="Double-click to reset to 1×"
            max={PLAYBACK_SPEEDS.length - 1}
            step={1}
            value={speedIndex(speed)}
            onChange={(next) => onSpeedChange(PLAYBACK_SPEEDS[next]!)}
            onDoubleClick={() => onSpeedChange(DEFAULT_SPEED)}
            onPointerDone={onPointerDone}
            className="w-full"
          />
          <div className="mt-2 grid grid-cols-4 gap-1">
            {SPEED_PRESETS.map((rate) => (
              <ToolbarButton
                key={rate}
                label={formatSpeed(rate)}
                tip="none"
                pressed={rate === speed}
                onClick={() => onSpeedChange(rate)}
                className={look === "shadcn" ? "!w-full" : "!h-8 !w-full !min-w-0 !px-0"}
              >
                <span className="text-small tabular-nums">{formatSpeed(rate)}</span>
              </ToolbarButton>
            ))}
          </div>
        </div>
      ) : null}
    </span>
  );
}

/** Half of Classic's thumb, in px. */
const KNOB = 8;

/** How far in from each end of a look's slider its thumb stops, and half the thumb, in px. */
const THUMB: Record<Look, { inset: number; half: number }> = {
  classic: { inset: KNOB, half: KNOB },
  glass: { inset: 0, half: 18 },
  shadcn: { inset: 6, half: 6 },
};

/**
 * The scrubber. Isolated so `timeupdate` never re-renders the volume slider or transport buttons. While playing without
 * a drag, the glass slider snaps in one frame per `timeupdate` instead of running a continuous spring at display refresh
 * rate. Under the pointer, and while dragged, it says which time is there.
 */
function SeekBar({ look, video, failed, onPointerDone }: { look: Look; video: HTMLVideoElement | null; failed: boolean; onPointerDone?: () => void }) {
  const state = useVideoState(video);
  const [interactive, setInteractive] = useState(false);
  const [dragging, setDragging] = useState(false);
  /** Where the pointer is, as a share of the video. */
  const [pointed, setPointed] = useState<number | null>(null);
  const track = useRef<HTMLDivElement>(null);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { inset, half } = THUMB[look];
  const { duration } = state;
  const playable = video !== null && duration > 0 && !failed;
  const played = playable ? Math.min(1, state.time / duration) : 0;
  const loaded = playable ? Math.min(1, state.buffered / duration) : 0;
  const time = clock(state.time);
  const length = clock(duration);

  useEffect(
    () => () => {
      if (settleTimer.current) clearTimeout(settleTimer.current);
    },
    [],
  );

  // The pointer leaves the bar long before a drag ends, so the drag is followed on the window.
  useEffect(() => {
    if (!dragging) return;
    const end = () => setDragging(false);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => {
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  }, [dragging]);

  function seek(value: number) {
    if (video) video.currentTime = value;
  }

  function startInteract() {
    if (settleTimer.current) {
      clearTimeout(settleTimer.current);
      settleTimer.current = null;
    }
    setInteractive(true);
  }

  function endInteract() {
    onPointerDone?.();
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => {
      settleTimer.current = null;
      setInteractive(false);
    }, 450);
  }

  function point(event: ReactPointerEvent) {
    const rect = track.current?.getBoundingClientRect();
    if (!rect || event.pointerType !== "mouse") return;
    setPointed(Math.min(1, Math.max(0, (event.clientX - rect.left - inset) / (rect.width - 2 * inset))));
  }

  /** A place along the track, from where the thumb stops at one end to where it stops at the other. */
  const along = (share: number) => `calc(${inset}px + (100% - ${2 * inset}px) * ${share})`;
  const shown = dragging ? played : pointed;
  return (
    <div className="flex w-full items-center gap-3">
      {look === "shadcn" ? null : <span className="min-w-9 flex-none text-right text-small tabular-nums">{time}</span>}
      <div
        ref={track}
        onPointerDownCapture={() => setDragging(true)}
        onPointerMove={point}
        onPointerLeave={() => setPointed(null)}
        className="group/seek relative min-w-0 flex-1"
      >
        <Slider
          label="Seek"
          valueText={`${time} of ${length}`}
          max={duration}
          step={0.1}
          value={Math.min(state.time, duration)}
          disabled={!playable}
          onChange={seek}
          onPointerStart={startInteract}
          onPointerDone={endInteract}
          motionSmoothing={interactive ? undefined : 3000}
          loaded={loaded}
          className="w-full"
        />
        {look !== "classic" && loaded > played ? (
          <span
            aria-hidden="true"
            className={cn("pointer-events-none absolute top-1/2 -translate-y-1/2 rounded-r-full bg-white/20", look === "glass" ? "h-2" : "h-1")}
            style={{ left: `calc(${along(played)} + ${half}px)`, right: `calc(100% - ${along(loaded)})` }}
          />
        ) : null}
        {playable && shown !== null ? (
          <span
            aria-hidden="true"
            className={cn("pointer-events-none absolute bottom-full z-20 mb-1 -translate-x-1/2 px-2 py-1 text-small font-medium text-on-stage tabular-nums", READOUT[look])}
            // Kept inside the bar at both ends.
            style={{ left: `clamp(1.5rem, ${along(shown)}, calc(100% - 1.5rem))` }}
          >
            {clock(shown * duration)}
          </span>
        ) : null}
      </div>
      {look === "shadcn" ? null : <span className="min-w-9 flex-none text-small text-on-stage/80 tabular-nums">{length}</span>}
    </div>
  );
}

const READOUT: Record<Look, string> = {
  classic: "rounded-sm bg-[#2c2c2e]",
  glass: "rounded-full bg-[#2c2c2e]",
  shadcn: "rounded-md bg-foreground !text-background",
};

/** The browser's own range with nothing but its thumb drawn, over a track that can show what is loaded and grows under the pointer. */
const RANGE = [
  "relative m-0 block h-6 w-full min-w-0 cursor-pointer appearance-none rounded-full bg-transparent disabled:cursor-not-allowed disabled:opacity-40",
  "[&::-webkit-slider-runnable-track]:h-4 [&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full",
  "[&::-webkit-slider-thumb]:bg-on-stage [&::-webkit-slider-thumb]:shadow-[0_0_0_1px_rgb(0_0_0/0.35)]",
  "[&::-webkit-slider-thumb]:scale-75 [&::-webkit-slider-thumb]:transition-[scale] [&::-webkit-slider-thumb]:duration-120 [&::-webkit-slider-thumb]:motion-reduce:transition-none",
  "hover:[&::-webkit-slider-thumb]:scale-100 active:[&::-webkit-slider-thumb]:scale-100",
].join(" ");

interface SliderProps {
  label: string;
  valueText?: string;
  title?: string;
  max: number;
  step: number;
  value: number;
  disabled?: boolean;
  onChange: (value: number) => void;
  onDoubleClick?: () => void;
  onPointerStart?: () => void;
  onPointerDone?: () => void;
  motionSmoothing?: number;
  /** How much is loaded, from 0 to 1. Only Classic draws it here; the others have no place for it in their slider. */
  loaded?: number;
  className: string;
}

/** A range from zero: the browser's own in Classic, the look's own in the others. */
function Slider({ label, valueText, title, max, step, value, disabled, onChange, onDoubleClick, onPointerStart, onPointerDone, motionSmoothing, loaded = 0, className }: SliderProps) {
  const glass = useGlass();
  if (useShadcn()) {
    return (
      <ShadcnSlider
        label={label}
        valueText={valueText}
        title={title}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={onChange}
        onDoubleClick={onDoubleClick}
        onPointerStart={onPointerStart}
        onPointerDone={onPointerDone}
        className={cn(className, "h-6 [&>*]:h-full [&>*>*]:h-full")}
      />
    );
  }
  if (glass) {
    return (
      <div
        title={title}
        onDoubleClick={onDoubleClick}
        onPointerDown={onPointerStart}
        onPointerUp={onPointerDone}
        onPointerCancel={onPointerDone}
        // The kit shows a slider's name above it and stops at 28rem; here the name is for screen readers only.
        className={cn("[&>div]:max-w-none [&>div]:gap-0 [&>div>div:first-child]:sr-only", disabled && "pointer-events-none opacity-40", className)}
      >
        <RangeSlider
          label={label}
          showValue={false}
          size="sm"
          max={max || 1}
          min={0}
          step={step}
          value={value}
          onChange={onChange}
          motionSmoothing={motionSmoothing}
        />
      </div>
    );
  }
  const along = (share: number) => `calc(${KNOB}px + (100% - ${2 * KNOB}px) * ${share})`;
  return (
    <div className={cn("group/range relative", className)}>
      <div
        aria-hidden="true"
        className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 overflow-hidden rounded-full bg-on-stage/25 transition-[height] duration-120 group-hover/range:h-1.5 motion-reduce:transition-none"
      >
        <span className="absolute inset-y-0 left-0 bg-on-stage/30" style={{ width: along(loaded) }} />
        <span className="absolute inset-y-0 left-0 bg-on-stage" style={{ width: along(max > 0 ? Math.min(1, value / max) : 0) }} />
      </div>
      <input
        type="range"
        aria-label={label}
        aria-valuetext={valueText}
        title={title}
        min={0}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
        onDoubleClick={onDoubleClick}
        onPointerUp={onPointerDone}
        className={RANGE}
      />
    </div>
  );
}
