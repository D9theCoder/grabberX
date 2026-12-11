/**
 * The pictures in the air and the places they have left. Apart from the views that draw them, so it can be tested
 * without a phone.
 */
import type { ImageRef, ImageSource } from "expo-image";
import type { Rect } from "@/lib/motion-core";
import type { SPRING } from "./motion";

export interface FlightSpec {
  /** A picture already decoded flies as itself. */
  source: ImageSource | ImageRef | string;
  /** Shown while `source` loads, e.g. the thumbnail already on screen. */
  placeholder?: ImageSource | string;
  /** Both in window coordinates. */
  from: Rect;
  to: Rect;
  radiusFrom?: number;
  radiusTo?: number;
  spring?: keyof typeof SPRING;
}

export interface Flying extends FlightSpec {
  id: number;
  ending: boolean;
  landed: () => void;
}

export interface Flight {
  /** Resolves when the picture is at its destination, where it stays until `end`, or when it is cancelled. */
  landed: Promise<void>;
  /** Takes the copy away, fading if the real picture may not be drawn yet. */
  end: (fade?: boolean) => void;
  /** Takes the copy away at once, wherever it is. */
  cancel: () => void;
}

let flights: readonly Flying[] = [];
const listeners = new Set<() => void>();
let ids = 0;

function publish(next: readonly Flying[]) {
  flights = next;
  for (const listener of listeners) listener();
}

export const subscribeFlights = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const currentFlights = () => flights;

export const removeFlight = (id: number) => publish(flights.filter((flight) => flight.id !== id));

export function fly(spec: FlightSpec): Flight {
  const id = ++ids;
  let landed: () => void = () => {};
  const done = new Promise<void>((resolve) => {
    // A flight whose screen went away must not leave its caller waiting.
    const timer = setTimeout(resolve, 1500);
    landed = () => {
      clearTimeout(timer);
      resolve();
    };
  });
  publish([...flights, { ...spec, id, ending: false, landed }]);
  return {
    landed: done,
    end: (fade = true) => {
      if (!fade) removeFlight(id);
      else publish(flights.map((flight) => (flight.id === id ? { ...flight, ending: true } : flight)));
    },
    cancel: () => {
      removeFlight(id);
      landed();
    },
  };
}

// A flight into a grid ends where its tile was when it set off, so a grid that moves underneath it has to end it.
const landings = new Set<() => void>();

/** Calls `abort`, once, if the grid is touched or scrolled before the returned function is called. */
export function whileLanding(abort: () => void): () => void {
  landings.add(abort);
  return () => {
    landings.delete(abort);
  };
}

export const hasLandings = () => landings.size > 0;

/** The grid is in use again: whatever was on its way into it is put in its place at once. */
export function interruptLandings() {
  if (landings.size === 0) return;
  const waiting = [...landings];
  landings.clear();
  for (const abort of waiting) abort();
}

// A tile or cover leaves a gap while anyone holds its picture. Each holder has its own token, so one that lets go
// late, or twice, can't give back a picture someone else has since taken.
const holds = new Map<string, Set<symbol>>();
// By picture, so taking one away doesn't wake every tile on screen.
const watching = new Map<string, Set<() => void>>();

const tell = (key: string) => {
  for (const listener of watching.get(key) ?? []) listener();
};

/** Takes a picture out of its place until the returned function is called. */
export function holdAway(key: string): () => void {
  const token = Symbol(key);
  const tokens = holds.get(key) ?? new Set<symbol>();
  holds.set(key, tokens.add(token));
  if (tokens.size === 1) tell(key);
  return () => {
    if (!tokens.delete(token) || tokens.size > 0) return;
    holds.delete(key);
    tell(key);
  };
}

export const isAway = (key: string) => holds.has(key);

export function watchAway(key: string, listener: () => void): () => void {
  const own = watching.get(key) ?? new Set<() => void>();
  watching.set(key, own.add(listener));
  return () => {
    own.delete(listener);
    if (own.size === 0) watching.delete(key);
  };
}

/**
 * The two views of a flying picture, each laid out once at the largest size it reaches so that only transforms
 * change on the way: `box` clips, and `picture` sits in its middle in the picture's own shape.
 */
export function flightLayout(from: Rect, to: Rect): { box: Rect; picture: Rect } {
  // One end shows the whole picture and the other a square crop of it, so the end furthest from square has its shape.
  const uneven = (rect: Rect) => Math.abs(Math.log(rect.width / rect.height));
  const shape = uneven(from) > uneven(to) ? from : to;
  const aspect = shape.width / shape.height;
  const width = Math.max(from.width, to.width);
  const height = Math.max(from.height, to.height);
  const covering = (rect: Rect) => Math.max(rect.width, rect.height * aspect);
  const wide = Math.max(covering(from), covering(to));
  const tall = wide / aspect;
  return {
    box: { left: to.left + (to.width - width) / 2, top: to.top + (to.height - height) / 2, width, height },
    picture: { left: (width - wide) / 2, top: (height - tall) / 2, width: wide, height: tall },
  };
}

/**
 * The transforms at `progress`. The box takes the shape the flight has there; the picture undoes the box's uneven
 * scale, so it stays unsquashed and covers it.
 */
export function flightFrame(from: Rect, to: Rect, layout: { box: Rect; picture: Rect }, progress: number) {
  "worklet";
  const width = Math.max(1, from.width + (to.width - from.width) * progress);
  const height = Math.max(1, from.height + (to.height - from.height) * progress);
  const away = 1 - progress;
  const scaleX = width / layout.box.width;
  const scaleY = height / layout.box.height;
  const cover = Math.max(width / layout.picture.width, height / layout.picture.height);
  return {
    x: (from.left + from.width / 2 - (to.left + to.width / 2)) * away,
    y: (from.top + from.height / 2 - (to.top + to.height / 2)) * away,
    scaleX,
    scaleY,
    pictureScaleX: cover / scaleX,
    pictureScaleY: cover / scaleY,
  };
}
