import { useEffect, useRef, useState } from "react";
import { Linking, StyleSheet, View } from "react-native";
import { MONTH_NAMES } from "@grabberx/shared/gallery/sections";
import type { ViewerFile } from "@grabberx/shared/gallery/sections";
import { formatBytes } from "@grabberx/shared/lib/format";
import { postInfoOf } from "@grabberx/shared/lib/post-info";
import type { PostMetadata } from "@grabberx/shared/lib/post-metadata";
import { fetchPostInfo } from "../core/api";
import type { Session } from "../core/api";
import type { Listing } from "../core/listing";
import { counted } from "../core/look";
import { keptCaption } from "../state/captions";
import { useLibrary } from "../state/library-context";
import { ExternalIcon } from "../ui/icons";
import { PressScale } from "../ui/motion";
import { Text } from "../ui/text";
import { space, TOUCH, type, useColors } from "../ui/theme";

const dateOf = (file: ViewerFile) => postInfoOf(file.item.name, file.site)?.date ?? new Date(file.item.mtimeMs);
/** A long caption shows this many lines until it is tapped. */
const CAPTION_LINES = 6;
const two = (value: number) => String(value).padStart(2, "0");
// By hand, not `toLocaleTimeString`: on Android that goes through Java, and the title is made on every redraw.
const timeOf = (date: Date) => `${two(date.getHours())}:${two(date.getMinutes())}`;
const dayOf = (date: Date) => `${date.getDate()} ${MONTH_NAMES[date.getMonth()]}`;

export function viewerTitle(file: ViewerFile): { day: string; sub: string } {
  const date = dateOf(file);
  const year = date.getFullYear() === new Date().getFullYear() ? "" : ` ${date.getFullYear()}`;
  const part = file.parts > 1 ? `, ${file.part + 1} of ${file.parts}` : "";
  return { day: `${dayOf(date)}${year}`, sub: `${timeOf(date)}${part}` };
}

/** What the PC read from gallery-dl's metadata, by file id; a few dozen, so swiping back needs no new read. */
const savedPosts = new Map<string, PostMetadata | null>();
const SAVED_POSTS_MAX = 64;

/** The PC's word, or what this phone has kept of it when there is none: away from the PC, or for a download the PC doesn't have yet. */
async function read(session: Session, file: ViewerFile, listing: Listing | null, away: boolean): Promise<PostMetadata | null> {
  const slash = file.item.path.lastIndexOf("/");
  const kept = () => keptCaption({ account: file.account, folder: slash < 0 ? "" : file.item.path.slice(0, slash), filename: file.item.path.slice(slash + 1) }, listing);
  if (away) {
    const post = await kept();
    // Not kept in here: the PC may know more once it answers.
    if (!post) throw new Error("Not known on this phone.");
    return post;
  }
  return fetchPostInfo(session, file.account, file.item.path).then(async (answer) => {
    const post = answer ?? (await kept());
    if (savedPosts.size >= SAVED_POSTS_MAX) savedPosts.delete(savedPosts.keys().next().value!);
    savedPosts.set(file.id, post);
    return post;
  });
}

const READ_AHEAD_MS = 600;

/** Has the caption of the file someone stays on before its details are opened, or the sheet would grow in the middle of its way up. */
export function useReadAhead(file: ViewerFile, on: boolean) {
  const { session, listing, problem } = useLibrary();
  const away = problem?.kind === "unreachable";
  const list = useRef(listing);
  list.current = listing;
  useEffect(() => {
    if (!on || !session || savedPosts.has(file.id)) return;
    const timer = setTimeout(() => void read(session, file, list.current, away).catch(() => {}), READ_AHEAD_MS);
    return () => clearTimeout(timer);
  }, [on, session, file, away]);
}

/** The post's own metadata from the PC while `open`, or null until it comes or where gallery-dl saved none. */
function usePostMetadata(file: ViewerFile, open: boolean): PostMetadata | null {
  const { session, listing, problem } = useLibrary();
  const away = problem?.kind === "unreachable";
  const list = useRef(listing);
  list.current = listing;
  const [answer, setAnswer] = useState<{ id: string; post: PostMetadata | null } | null>(null);
  const known = savedPosts.has(file.id);
  useEffect(() => {
    if (!open || !session || known) return;
    let cancelled = false;
    read(session, file, list.current, away)
      .then((post) => {
        if (!cancelled) setAnswer({ id: file.id, post });
      })
      // Not kept: the PC may only be out of reach for now.
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, session, known, away, file.id, file.account, file.item.path]);
  return savedPosts.get(file.id) ?? (answer?.id === file.id ? answer.post : null);
}

const CAPTION_AWAY = "The caption and the time of the post are on your PC, and it can't be reached right now.";

export function ViewerDetails({ file, size, open = true }: { file: ViewerFile; size: { width: number; height: number } | null; open?: boolean }) {
  const colors = useColors();
  const post = usePostMetadata(file, open);
  const { problem } = useLibrary();
  // Asked before and without one, the post has none.
  const missing = post === null && problem?.kind === "unreachable" && !savedPosts.has(file.id);
  const [longCaption, setLongCaption] = useState<string | null>(null);
  const date = post?.postedAt != null ? new Date(post.postedAt) : dateOf(file);
  const url = post?.url ?? postInfoOf(file.item.name, file.site)?.url;
  const caption = post?.caption ?? null;
  const rows: [string, string][] = [
    ["Account", file.account],
    ["Post", `${file.part + 1} of ${counted(file.parts, "file")}`],
    ...(size ? [["Dimensions", `${size.width} × ${size.height}`] as [string, string]] : []),
    ["Size", formatBytes(file.item.size)],
    ["File", file.item.name],
  ];
  return (
    <View style={styles.details}>
      <Text style={[type.title, { color: colors.ink }]}>
        {dayOf(date)} {date.getFullYear()}, {timeOf(date)}
      </Text>
      {caption ? (
        <Text
          selectable
          numberOfLines={longCaption === file.id ? undefined : CAPTION_LINES}
          onPress={() => setLongCaption((shown) => (shown === file.id ? null : file.id))}
          style={[type.body, { color: colors.ink }]}
        >
          {caption}
        </Text>
      ) : missing ? (
        <Text style={[type.small, { color: colors.ink2 }]}>{CAPTION_AWAY}</Text>
      ) : null}
      <View style={styles.rows}>
        {rows.map(([name, value]) => (
          <View key={name} style={styles.row}>
            <Text style={[type.small, styles.name, { color: colors.ink2 }]}>{name}</Text>
            <Text selectable style={[type.small, styles.value, { color: colors.ink }, name === "File" && styles.mono]}>
              {value}
            </Text>
          </View>
        ))}
      </View>
      {url ? (
        <PressScale accessibilityRole="link" to={1} dim={0.5} onPress={() => void Linking.openURL(url)} style={styles.link}>
          <Text style={[type.body, { color: colors.accent }]}>Open the post</Text>
          <ExternalIcon color={colors.accent} size={16} />
        </PressScale>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  details: { paddingHorizontal: space.screen, paddingBottom: space.medium, gap: 10 },
  rows: { gap: 6 },
  row: { flexDirection: "row", gap: space.screen },
  name: { width: 84 },
  value: { flex: 1, fontVariant: ["tabular-nums"] },
  mono: { fontFamily: "monospace" },
  link: { flexDirection: "row", alignItems: "center", gap: space.tight, alignSelf: "flex-start", minHeight: TOUCH },
});
