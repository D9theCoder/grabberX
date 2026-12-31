import { router, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { SIMILAR_PROBLEMS, similarText } from "@grabberx/shared/lib/similar";
import type { SimilarAnswer } from "@grabberx/shared/lib/similar";
import { fetchSimilar, fetchSimilarProgress } from "../core/api";
import { postKeysByAccount } from "../core/favorites";
import { similarOf } from "../core/similar";
import { openAlbumFrom } from "../gallery/album-origin";
import { CollectionScreen } from "../gallery/collection-screen";
import type { CollectionOrder } from "../gallery/collection-screen";
import { useLibrary } from "../state/library-context";
import { similarOnPhone } from "../state/looks";
import { usePc } from "../state/use-pc";
import { SecondaryButton } from "../ui/controls";
import { StarIcon } from "../ui/icons";
import { ByNameIcon, CalendarIcon, PhotoIcon } from "../ui/menu-icons";
import { useHideTabs } from "../ui/tab-space";
import { Text } from "../ui/text";
import { type, useColors } from "../ui/theme";
import { Loading } from "../ui/loading";

const POLL_MS = 2000;
const ORDERS: CollectionOrder[] = [
  { value: "alike", label: "Most alike", hint: "All accounts together", icon: PhotoIcon },
  { value: "date", label: "Date", hint: "All accounts together", icon: CalendarIcon },
  { value: "name", label: "Account name", icon: ByNameIcon },
];

const NOT_COMPARED = "Your PC hadn't compared this file yet when this phone last heard from it.";

/** What the phone's own copy says while the PC is away. Null when there is none, undefined until it is known. */
function useSimilarHere(away: boolean, account: string, path: string): SimilarAnswer | null | undefined {
  const asked = `${account}/${path}`;
  const [found, setFound] = useState<{ asked: string; answer: SimilarAnswer | null }>();
  useEffect(() => {
    if (!away) return;
    let alive = true;
    void similarOnPhone(account, path)
      .catch(() => null)
      .then((answer) => alive && setFound({ asked, answer }));
    return () => {
      alive = false;
    };
  }, [away, account, path, asked]);
  return found?.asked === asked ? found.answer : undefined;
}

/** What looks most like one photo or video, from every account. The PC compares them, and the phone goes by its copy while the PC is away. It lies over the tabs, as any of them can open it. */
export default function SimilarScreen() {
  const { account = "", path = "" } = useLocalSearchParams<{ account: string; path: string }>();
  const { listing, problem } = useLibrary();
  const colors = useColors();
  useHideTabs(true);
  // Asked again only when the button says so: a grid that changed by itself would move under the finger.
  const [turn, setTurn] = useState(0);
  const pc = usePc(`similar:${account}/${path}:${turn}`, (session) => fetchSimilar(session, account, path), () => null);
  const away = problem?.kind === "unreachable";
  const here = useSimilarHere(away, account, path);
  // What the PC said already stays: it knows of more than the phone's copy.
  const answer = pc.data ?? (away ? here : pc.data);
  const now = usePc(`similar-progress:${turn}`, fetchSimilarProgress, (data) => (data?.running !== false ? POLL_MS : null));
  const progress = now.data ?? answer?.progress;
  const collection = useMemo(() => (listing && answer ? similarOf(listing, answer.files) : null), [listing, answer]);
  const starred = useMemo(() => new Map(listing?.accounts.map(({ folder, favorites }) => [folder, new Set(favorites)])), [listing]);
  const starredOf = useCallback((name: string) => starred.get(name), [starred]);
  const text = answer && progress ? (answer.problem ? (answer === here ? NOT_COMPARED : SIMILAR_PROBLEMS[answer.problem]) : similarText(answer.files.length, progress)) : "";
  const hasMore = answer !== null && answer !== undefined && progress !== undefined && progress.done > answer.progress.done && answer.progress.running;

  const nothing = () => {
    if (answer) return text;
    if (away) return answer === null ? "Your PC compares the pictures. Open this once while it can be reached, and this phone keeps a copy." : undefined;
    if (answer === null) return "Update grabberX on the PC to find pictures that look alike.";
    return pc.error;
  };
  const again = answer?.progress.running && !answer.problem ? <SecondaryButton label="Look again" disabled={!hasMore} onPress={() => setTurn((at) => at + 1)} /> : null;

  return (
    <CollectionScreen
      title="More like this"
      collection={collection}
      subtitle={text}
      orders={ORDERS}
      back={{ label: "Back", onPress: () => (router.canGoBack() ? router.back() : router.replace("/")) }}
      starred={starredOf}
      onOpenAccount={(name) => openAlbumFrom("similar", name)}
      tools={() => again}
      action={({ tiles, blocked, actions, done }) => ({
        label: "Favorite",
        icon: (color) => <StarIcon color={color} />,
        disabled: tiles.length === 0,
        blocked: blocked.favorite,
        onPress: () => {
          for (const [name, own] of postKeysByAccount(tiles)) void actions.favorite(name, own, true);
          done();
        },
      })}
      empty={({ query, total }) => {
        const words = total === 0 ? nothing() : query !== "" ? "No account with these files has that name." : "None of these files is of that kind.";
        return words ? <Text style={[type.body, { color: colors.ink2 }]}>{words}</Text> : <Loading />;
      }}
    />
  );
}
