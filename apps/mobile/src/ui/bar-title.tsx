/**
 * What a screen's bar knows of the list under it. Liquid Glass lays its ground there once something is under the bar.
 * Material's top app bar takes over a screen's name once the large title under it has scrolled away. Every screen of the
 * tabs has a place for that (`held-screens.tsx`): the title says its name there, the list how far it is, the bar shows it.
 */
import { createContext, use, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import type { SharedValue } from "react-native-reanimated";
import { SPRINGS } from "../core/expressive";
import { useLook } from "./look";
import { QUICK } from "./motion";

/** Past this the large title's words are under the bar: its line is 40 dp, and the letters end some way above that. */
const GONE_AT = 30;
/** Past this something of the page is under Liquid Glass's bar. */
const UNDER_AT = 4;

interface BarTitle {
  /** 0 while the large title is seen, 1 once the bar has it. */
  shown: SharedValue<number>;
  /** 0 while the page is at its top, 1 once it lies under the bar. */
  under: SharedValue<number>;
  scrolled: (y: number) => void;
  setName: (name: string | null) => void;
}

const BarTitleContext = createContext<BarTitle | null>(null);
// Apart from the rest: only the bar draws again when the name comes.
const NameContext = createContext<string | null>(null);

export function BarTitlePlace({ children }: { children: ReactNode }) {
  const [name, setName] = useState<string | null>(null);
  const shown = useSharedValue(0);
  const under = useSharedValue(0);
  const { still } = useLook();
  const place = useMemo<BarTitle>(() => {
    let past = false;
    let covered = false;
    return {
      shown,
      under,
      setName,
      scrolled: (y) => {
        if (y > UNDER_AT !== covered) {
          covered = !covered;
          under.value = withTiming(covered ? 1 : 0, QUICK);
        }
        if (y > GONE_AT === past) return;
        past = !past;
        const to = past ? 1 : 0;
        shown.value = still ? to : withSpring(to, SPRINGS.effects);
      },
    };
  }, [shown, under, still]);
  return (
    <BarTitleContext value={place}>
      <NameContext value={name}>{children}</NameContext>
    </BarTitleContext>
  );
}

/** For the bar: the name of the screen and how much of it to show. */
export function useBarTitle(): { name: string | null; shown: SharedValue<number> | null } {
  const place = use(BarTitleContext);
  const name = use(NameContext);
  return { name, shown: place?.shown ?? null };
}

/** For the ground of Liquid Glass's bar. */
export const useUnderBar = () => use(BarTitleContext)?.under ?? null;

/** For the screen's list. */
export const useBarScroll = () => use(BarTitleContext)?.scrolled;

/** For the large title itself. */
export function useNameBar(name: string) {
  const setName = use(BarTitleContext)?.setName;
  const { material } = useLook();
  useEffect(() => {
    if (material) setName?.(name);
  }, [material, name, setName]);
}
