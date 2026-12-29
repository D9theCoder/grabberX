import { useFocusEffect } from "expo-router";
import { createContext, use, useCallback, useRef, useState } from "react";
import { AppState } from "react-native";
import { ApiError } from "../core/api";
import type { Session } from "../core/api";
import type { ActionDone } from "../core/api";
import { useMessage } from "../ui/bars";
import type { Message } from "../ui/bars";
import { useLibrary } from "./library-context";

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : "That didn't work on the PC. Try again.");

/** False around a part of a screen that is kept but out of sight, such as the Library's other view: it asks the PC nothing. */
export const InSight = createContext(true);

/** Longer than any way back to a screen. What is already on it is asked for again only then, and not in the middle of the movement. */
const BACK_MS = 450;

/**
 * Something read from the PC while its screen is in front: at once, or after the way back to it when there is an answer to show already, then again after as long as `every` says (not at
 * all for null), and when the app comes back. A new `key` throws away what was read for the old one.
 */
export function usePc<T>(key: string, read: (session: Session) => Promise<T>, every: (data: T | undefined) => number | null) {
  const { session, connection, problem, refresh } = useLibrary();
  const inSight = use(InSight);
  const [state, setState] = useState<{ key: string; data?: T; error: string | null; at: number }>({ key, error: null, at: 0 });
  const latest = useRef({ read, every, data: undefined as T | undefined, away: false });
  const now = state.key === key ? state : { key, error: null, at: 0 };
  latest.current = { read, every, data: "data" in now ? now.data : undefined, away: problem?.kind === "unreachable" };
  /** Starts the next read now. */
  const poke = useRef<() => Promise<void>>(async () => {});

  useFocusEffect(
    useCallback(() => {
      if (!session || !inSight) return;
      let alive = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      // Only the newest read may answer, so one started before a change can't undo what it shows.
      let newest = 0;
      const tick = async (): Promise<void> => {
        clearTimeout(timer);
        const turn = ++newest;
        let data = latest.current.data;
        try {
          data = await latest.current.read(session);
          if (!alive || turn !== newest) return;
          setState({ key, data, error: null, at: Date.now() });
        } catch (error) {
          if (!alive || turn !== newest) return;
          // The library's own refresh is what unpairs the phone, and what the whole app learns from that the PC is gone.
          if (error instanceof ApiError && (error.kind === "unauthorized" || (error.kind === "unreachable" && !latest.current.away))) void refresh();
          setState((old) => ({ key, data: old.key === key ? old.data : undefined, error: reasonOf(error), at: Date.now() }));
        }
        const wait = latest.current.every(data);
        if (wait !== null && AppState.currentState === "active") timer = setTimeout(() => void tick(), wait);
      };
      poke.current = tick;
      if (latest.current.data === undefined) void tick();
      else timer = setTimeout(() => void tick(), BACK_MS);
      const subscription = AppState.addEventListener("change", (next) => {
        if (next === "active") void tick();
      });
      return () => {
        alive = false;
        clearTimeout(timer);
        subscription.remove();
        poke.current = async () => {};
      };
      // `connection` reads again as soon as a lost PC answers.
    }, [session, key, connection, refresh, inSight]),
  );

  const reload = useCallback(() => poke.current(), []);
  return {
    data: "data" in now ? now.data : undefined,
    error: now.error,
    /** When the PC last answered; 0 until it has. */
    at: now.at,
    reload,
  };
}

/** Asking the PC to do something, one thing at a time, with one place that says how it went. */
export function useAct() {
  const { session, problem, refresh } = useLibrary();
  const [busy, setBusy] = useState<string | null>(null);
  const { message, say } = useMessage(busy !== null);
  const running = useRef(false);

  /** Resolves to the answer, or null when it failed (already said) or something else was still going. */
  const perform = useCallback(
    async <T = ActionDone>(name: string, job: (session: Session) => Promise<T>, done?: (answer: T) => string | Message | null): Promise<T | null> => {
      if (!session || running.current) return null;
      running.current = true;
      setBusy(name);
      try {
        const answer = await job(session);
        const text = done?.(answer);
        if (typeof text === "string") say(text);
        else if (text) say(text.text, text.danger, text.action);
        return answer;
      } catch (error) {
        if (error instanceof ApiError && error.kind === "unauthorized") void refresh();
        say(reasonOf(error), true);
        return null;
      } finally {
        running.current = false;
        setBusy(null);
      }
    },
    [session, say, refresh],
  );

  return { busy, message, say, perform, away: problem?.kind === "unreachable" };
}
