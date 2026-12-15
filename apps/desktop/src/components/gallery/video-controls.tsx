"use client";

import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ExpandIcon, pathIcon } from "@/components/gallery/gallery-icons";
import { formatDuration } from "@grabberx/shared/lib/post-info";
import { Toolbar, ToolbarButton } from "@/components/gallery/toolbar";
import { RangeSlider } from "@/components/liquid-glass/controls/RangeSlider";
import { GlassButtonGroup } from "@/components/liquid-glass/glass-button-group";
import { useGlass, useShadcn } from "@/components/look-provider";
import { ShadcnSlider } from "@/components/ui/shadcn";
import { togglePlayback, updateVideoPrefs, useCanFullscreen, useVideoPlayback, useVideoState } from "@/components/gallery/video-hooks";
import type { SkipFlashState } from "@/components/gallery/video-hooks";
import { DEFAULT_SPEED, formatSpeed, PLAYBACK_SPEEDS, SKIP_SECONDS, speedIndex } from "@grabberx/shared/gallery/video-player";
import type { VideoPrefs } from "@grabberx/shared/gallery/video-player";
import type { SmoothState } from "@/components/gallery/use-smooth-video";
import { chooseSmoothAction, getSmoothChoiceAction } from "@/app/settings/smooth-actions";
import type { SmoothChoice } from "@/app/settings/smooth-actions";
import { AlgorithmPicker } from "@/components/gallery/algorithm-picker";
import { PlayIcon, SmoothIcon } from "@/components/icons";
import { cn } from "@/lib/cn";

const PauseIcon = pathIcon("M8 5v14M16 5v14");
const VolumeIcon = pathIcon("M4 9v6h4l5 4V5L8 9zM16.5 9a4 4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11");
const MutedIcon = pathIcon("M4 9v6h4l5 4V5L8 9zM16.5 9.5l5 5M21.5 9.5l-5 5");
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

// The player draws no glass: the video under it would have to be bent again on every frame.
const FLAT_BAR = "!border-transparent !bg-white/10 !text-white !shadow-none !backdrop-blur-none [&_button:hover]:bg-white/15 [&_button]:h-8";

function cluster(label: string, children: ReactNode) {
  return (
    <GlassButtonGroup glass={false} material="clear" size="lg" aria-label={label} className={FLAT_BAR}>
      {children}
    </GlassButtonGroup>
  );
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

export interface VideoControlsProps {
  video: HTMLVideoElement | null;
  prefs: VideoPrefs;
  /** What smooth motion is doing with this video. */
  smooth: SmoothState | "unavailable";
  /** Called after another algorithm is saved, so the video is made again with it. */
  onAlgorithm: () => void;
  speed: number;
  onSpeedChange: (speed: number) => void;
  onSkip: (delta: number) => void;
  onFullscreen: () => void;
  fullscreen: boolean;
  /** After a pointer drag on a slider, so the viewer can take focus back and keep its keyboard shortcuts. */
  onPointerDone?: () => void;
}

const SLIDER = "min-w-0 cursor-pointer accent-on-stage disabled:cursor-not-allowed disabled:opacity-40";

/**
 * The player's own control bar. It sits next to the stage, not inside it, so zooming the picture never scales
 * the controls, and fullscreen is always the viewer's (never the video's), so zoom keeps working there.
 */
export function VideoControls({ video, prefs, smooth, onAlgorithm, speed, onSpeedChange, onSkip, onFullscreen, fullscreen, onPointerDone }: VideoControlsProps) {
  const playback = useVideoPlayback(video);
  const canFullscreen = useCanFullscreen();
  const glass = useGlass();
  const [speedOpen, setSpeedOpen] = useState(false);
  /** Kept after the picker closes, so it leaves with its rows still in it. */
  const [choice, setChoice] = useState<SmoothChoice | null>(null);
  const [picking, setPicking] = useState(false);
  const [bar, setBar] = useState<HTMLDivElement | null>(null);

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
  const playable = video !== null && playback.duration > 0;
  const silent = prefs.muted || prefs.volume === 0;

  const transport = (
    <>
      <ToolbarButton className="shrink-0" label={playback.paused ? "Play" : "Pause"} onClick={() => togglePlayback(video)} disabled={!video}>
        {playback.paused ? <PlayIcon /> : <PauseIcon />}
      </ToolbarButton>
      <ToolbarButton className="shrink-0" label={`Back ${SKIP_SECONDS} seconds`} onClick={() => onSkip(-SKIP_SECONDS)} disabled={!playable}>
        <SkipIcon direction="back" />
      </ToolbarButton>
      <ToolbarButton className="shrink-0" label={`Forward ${SKIP_SECONDS} seconds`} onClick={() => onSkip(SKIP_SECONDS)} disabled={!playable}>
        <SkipIcon direction="forward" />
      </ToolbarButton>
    </>
  );
  const mute = (
    <ToolbarButton className="shrink-0" label={silent ? "Unmute" : "Mute"} onClick={() => updateVideoPrefs({ muted: !prefs.muted })}>
      {silent ? <MutedIcon /> : <VolumeIcon />}
    </ToolbarButton>
  );
  const volume = (
    <Slider
      label="Volume"
      max={1}
      step={0.05}
      value={prefs.muted ? 0 : prefs.volume}
      onChange={(next) => updateVideoPrefs({ volume: next, muted: false })}
      onPointerDone={onPointerDone}
      className="hidden w-20 sm:block"
    />
  );
  const smoothButton = (
    <ToolbarButton
      className="shrink-0"
      label={SMOOTH_LABELS[smooth]}
      pressed={prefs.smooth && smooth !== "unavailable"}
      onClick={() => updateVideoPrefs({ smooth: !prefs.smooth })}
      disabled={smooth === "unavailable"}
    >
      <SmoothIcon />
    </ToolbarButton>
  );
  const algorithmButton = (
    <AlgorithmPicker choice={choice} open={picking} onOpenChange={(open) => void pick(open)} onChoose={(change) => void choose(change)} container={bar}>
      <ToolbarButton className="shrink-0 !w-7 min-w-0" label="Interpolation algorithm" disabled={smooth === "unavailable"}>
        <UpIcon />
      </ToolbarButton>
    </AlgorithmPicker>
  );
  const motion = (
    <>
      {smoothButton}
      {algorithmButton}
    </>
  );
  const speedButton = (
    <ToolbarButton className="shrink-0" label="Playback speed" pressed={speedOpen} onClick={() => setSpeedOpen((open) => !open)}>
      <span className="text-small tabular-nums">{formatSpeed(speed)}</span>
    </ToolbarButton>
  );
  const speedBar = speedOpen ? (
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
      className="w-24 min-w-10 shrink sm:w-32"
    />
  ) : null;
  const fill = canFullscreen ? (
    <ToolbarButton className="shrink-0" label={fullscreen ? "Exit fullscreen" : "Fullscreen"} pressed={fullscreen} onClick={onFullscreen}>
      <ExpandIcon />
    </ToolbarButton>
  ) : null;

  return (
    <div ref={setBar} role="group" aria-label="Video controls" data-video-controls className="relative flex flex-none flex-col border-t border-on-stage/20 px-3 pt-2 pb-1 text-on-stage">
      <SeekRow video={video} onPointerDone={onPointerDone} />

      {glass ? (
        // Each cluster is its own pill, with the sliders between them.
        <div className="flex items-center gap-2 pb-1">
          {cluster("Playback", transport)}
          <span className="flex-1" />
          {cluster("Sound", mute)}
          {volume}
          {cluster("Motion", motion)}
          {cluster("Speed", speedButton)}
          {speedBar}
          {fill ? cluster("Screen", fill) : null}
        </div>
      ) : (
        <Toolbar label="Playback" className="[&_button]:h-8">
          {transport}
          <span className="flex-1" />
          {mute}
          {volume}
          {motion}
          {speedButton}
          {speedBar}
          {fill}
        </Toolbar>
      )}
    </div>
  );
}

/**
 * Isolated so `timeupdate` never re-renders the volume slider or transport buttons. While playing without a drag,
 * the glass slider snaps in one frame per `timeupdate` instead of running a continuous spring at display refresh rate.
 */
function SeekRow({ video, onPointerDone }: { video: HTMLVideoElement | null; onPointerDone?: () => void }) {
  const state = useVideoState(video);
  const [interactive, setInteractive] = useState(false);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const playable = video !== null && state.duration > 0;
  const time = formatDuration(state.time) || "0:00";
  const length = formatDuration(state.duration) || "0:00";

  useEffect(
    () => () => {
      if (settleTimer.current) clearTimeout(settleTimer.current);
    },
    [],
  );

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

  return (
    <div className="flex items-center gap-3">
      <span className="w-10 flex-none text-right text-small tabular-nums">{time}</span>
      <Slider
        label="Seek"
        valueText={`${time} of ${length}`}
        max={state.duration}
        step={0.1}
        value={Math.min(state.time, state.duration)}
        disabled={!playable}
        onChange={seek}
        onPointerStart={startInteract}
        onPointerDone={endInteract}
        motionSmoothing={interactive ? undefined : 3000}
        className="flex-1"
      />
      <span className="w-10 flex-none text-small text-on-stage/80 tabular-nums">{length}</span>
    </div>
  );
}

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
  className: string;
}

/** A range from zero: the browser's own in Classic, the look's own in the others. */
function Slider({ label, valueText, title, max, step, value, disabled, onChange, onDoubleClick, onPointerStart, onPointerDone, motionSmoothing, className }: SliderProps) {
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
        className={cn(className, "h-6")}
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
  return (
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
      className={cn(SLIDER, "h-6", className)}
    />
  );
}
