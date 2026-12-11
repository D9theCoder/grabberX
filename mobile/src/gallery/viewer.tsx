import { Image } from "expo-image";
import { StatusBar } from "expo-status-bar";
import { useVideoPlayer } from "expo-video";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { BackHandler, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ViewerFile } from "@/components/gallery/sections";
import { formatBytes, formatCount } from "@/lib/format";
import type { OfflineIndexFile } from "@/lib/offline";
import { postInfoOf } from "@/lib/post-info";
import { originalSource, thumbSource } from "../core/api";
import type { Session } from "../core/api";
import type { AccountView } from "../core/library";
import { useLibrary } from "../state/library-context";
import { ActionBar } from "../ui/action-bar";
import { PlayIcon, SaveIcon, ShareIcon, StarIcon, TrashIcon } from "../ui/icons";
import { Stage, StageActions, StagePanel, StageTop } from "../ui/stage";
import { ON_STAGE, STAGE, type } from "../ui/theme";
import type { FileActions } from "./use-file-actions";
import { useViewerGestures } from "./use-viewer-gestures";
import type { ViewerMotion } from "./use-viewer-gestures";
import { VideoControls, VideoSurface } from "./video";

/** The black between two pages while swiping. */
const PAGE_GAP = 16;

export function Viewer({
  view,
  startIndex,
  actions,
  onClose,
  onDeleted,
}: {
  view: AccountView;
  startIndex: number;
  actions: FileActions;
  /** Gets the index of the file that was on screen. */
  onClose: (index: number) => void;
  /** Without it the viewer has no Delete, as in Favorites. */
  onDeleted?: (index: number, ids: Set<string>) => void;
}) {
  const { session, problem, connection, sync, listing, refresh } = useLibrary();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [size, setSize] = useState({ width, height });
  const [index, setIndex] = useState(startIndex);
  const [chrome, setChrome] = useState(true);
  // Pixel sizes learned from loaded pictures, for files the PC's listing has none for.
  const [measured, setMeasured] = useState<Record<string, number>>({});
  // Pictures that arrived in full, from the PC, the phone's cache or a saved copy.
  const [loaded, setLoaded] = useState<ReadonlySet<string>>(new Set());

  const file = view.files[index]!;
  const data = view.source.get(file.id)!;
  const aspect = data.width && data.height ? data.width / data.height : (measured[file.id] ?? size.width / size.height);

  const close = useCallback(() => onClose(index), [onClose, index]);
  const toggleChrome = useCallback(() => setChrome((value) => !value), []);
  const motion = useViewerGestures({
    count: view.files.length,
    startIndex,
    size,
    aspect,
    onIndex: setIndex,
    onTap: toggleChrome,
    onClose: close,
  });

  const { dismiss } = motion;
  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      dismiss();
      return true;
    });
    return () => subscription.remove();
  }, [dismiss]);

  const away = problem?.kind === "unreachable";
  const copy = sync?.copyUri(data) ?? null;
  // The saved copy stands in only while the PC can't be reached.
  const localVideo = away ? copy : null;
  const videoSource = useMemo(() => {
    if (!session || data.kind !== "video") return null;
    if (localVideo) return { uri: localVideo };
    if (away) return null;
    const { uri, headers } = originalSource(session, data);
    return { uri, headers };
    // `connection` is here to retry a video that failed while the PC was away.
  }, [session, data, connection, away, localVideo]);
  const player = useVideoPlayer(videoSource, (created) => {
    created.timeUpdateEventInterval = 0.25;
    created.play();
  });

  const backdrop = useAnimatedStyle(() => ({ opacity: motion.shown.value * (1 - motion.pulled.value) }));
  const overlay = useAnimatedStyle(() => ({ opacity: motion.shown.value * (1 - Math.min(1, motion.pulled.value * 4)) }));

  if (!session) return null;
  const date = new Date(postInfoOf(data.filename, file.site)?.date?.getTime() ?? data.mtime);
  const pages = [index - 1, index, index + 1].filter((page) => page >= 0 && page < view.files.length);
  const favorite = listing?.accounts.find((account) => account.folder === file.account)?.favorites?.includes(file.postKey) ?? false;
  let note: string | null = null;
  if (away) {
    if (copy) note = "Can't reach your PC. Showing the saved offline copy.";
    else if (data.kind === "video") note = "This video isn't saved on this phone. It plays when your PC can be reached.";
    else if (!loaded.has(file.id)) note = "This photo isn't saved on this phone. It shows in full when your PC can be reached.";
  }

  return (
    <View
      accessibilityViewIsModal
      style={StyleSheet.absoluteFill}
      onLayout={(event) => {
        const { width: w, height: h } = event.nativeEvent.layout;
        setSize((current) => (current.width === w && current.height === h ? current : { width: w, height: h }));
      }}
    >
      <StatusBar style="light" />
      <Stage
        media={
          <>
            <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: STAGE }, backdrop]} />
            <GestureDetector gesture={motion.gesture}>
              <Animated.View style={StyleSheet.absoluteFill} collapsable={false}>
                {pages.map((page) => {
                  const shown = view.files[page]!;
                  return (
                    <Page key={shown.id} page={page} motion={motion} width={size.width}>
                      <PageContent
                        session={session}
                        file={shown}
                        data={view.source.get(shown.id)!}
                        connection={connection}
                        away={away}
                        copy={sync?.copyUri(view.source.get(shown.id)!) ?? null}
                        savedThumb={sync?.thumbUri(view.source.get(shown.id)!) ?? null}
                        onLoaded={(value) => {
                          if (value) setMeasured((current) => (current[shown.id] ? current : { ...current, [shown.id]: value }));
                          setLoaded((current) => (current.has(shown.id) ? current : new Set(current).add(shown.id)));
                        }}
                        // The PC may be gone before anything else has noticed.
                        onFailed={() => void refresh()}
                      />
                      {page === index && videoSource ? <VideoSurface key={videoSource.uri} player={player} /> : null}
                    </Page>
                  );
                })}
              </Animated.View>
            </GestureDetector>
          </>
        }
      >
        {chrome ? (
          <Animated.View style={[StyleSheet.absoluteFill, overlay]} pointerEvents="box-none">
            <StageTop
              onClose={dismiss}
              title={date.toLocaleDateString("en-US", { day: "numeric", month: "long", year: "numeric" })}
              subtitle={`${formatCount(index + 1)} of ${formatCount(view.files.length)}${
                file.parts > 1 ? ` · ${file.part + 1} of ${file.parts} in this post` : ""
              } · ${formatBytes(data.size)}`}
            />
            <View style={styles.fill} pointerEvents="none" />
            <View style={[styles.bottom, { paddingBottom: insets.bottom + 8 }]} pointerEvents="box-none">
              {actions.message || note ? (
                <StagePanel style={styles.offline}>
                  <Text accessibilityRole={actions.message ? "alert" : undefined} style={[type.small, styles.offlineText]}>
                    {actions.message?.text ?? note}
                  </Text>
                </StagePanel>
              ) : null}
              {videoSource ? <VideoControls key={videoSource.uri} player={player} duration={data.duration} /> : null}
              <StageActions>
                <ActionBar
                  onStage
                  onBlocked={(why) => actions.say(why, true)}
                  actions={[
                    {
                      label: "Save to phone",
                      icon: (color) => <SaveIcon color={color} />,
                      disabled: actions.busy,
                      blocked: actions.blocked.transfer,
                      onPress: () => void actions.save([data]),
                    },
                    {
                      label: "Share",
                      icon: (color) => <ShareIcon color={color} />,
                      disabled: actions.busy,
                      blocked: actions.blocked.transfer,
                      onPress: () => void actions.share(data),
                    },
                    {
                      label: favorite ? "Unfavorite" : "Favorite",
                      icon: (color) => <StarIcon color={color} filled={favorite} />,
                      blocked: actions.blocked.favorite,
                      onPress: () => void actions.favorite(file.account, [file.postKey], !favorite),
                    },
                    ...(onDeleted
                      ? [
                          {
                            label: "Delete",
                            icon: (color: string) => <TrashIcon color={color} />,
                            disabled: actions.busy,
                            blocked: actions.blocked.remove,
                            onPress: () => actions.remove(file.account, [data], (ids) => onDeleted(index, ids)),
                          },
                        ]
                      : []),
                  ]}
                />
              </StageActions>
            </View>
          </Animated.View>
        ) : null}
      </Stage>
    </View>
  );
}

function Page({ page, motion, width, children }: { page: number; motion: ViewerMotion; width: number; children: ReactNode }) {
  const { pager, active, x, y, scale, dragY, pulled, shown } = motion;
  const style = useAnimatedStyle(() => {
    const offset = (page - pager.value) * (width + PAGE_GAP);
    if (active.value !== page) {
      return { opacity: shown.value, transform: [{ translateX: offset }, { translateY: 0 }, { scale: 1 }] };
    }
    return {
      opacity: shown.value,
      transform: [
        { translateX: offset + x.value },
        { translateY: y.value + dragY.value },
        { scale: scale.value * (1 - pulled.value * 0.3) },
      ],
    };
  });
  return <Animated.View style={[StyleSheet.absoluteFill, style]}>{children}</Animated.View>;
}

const PageContent = memo(
  function PageContent({
    session,
    file,
    data,
    connection,
    away,
    copy,
    savedThumb,
    onLoaded,
    onFailed,
  }: {
    session: Session;
    file: ViewerFile;
    data: OfflineIndexFile;
    connection: number;
    away: boolean;
    /** The offline copy on this phone, when there is one. */
    copy: string | null;
    savedThumb: string | null;
    /** The picture is on screen in full; the aspect is its width over height. */
    onLoaded: (aspect: number | null) => void;
    onFailed: () => void;
  }) {
    const [failed, setFailed] = useState(-1);
    const thumb = savedThumb ? { uri: savedThumb } : thumbSource(session, data);
    if (data.kind === "video") {
      return (
        <View style={styles.center}>
          <Image source={thumb} cachePolicy="memory-disk" contentFit="contain" style={StyleSheet.absoluteFill} />
          <PlayIcon color={ON_STAGE} size={56} />
        </View>
      );
    }
    const local = copy !== null && (away || failed === connection);
    return (
      <Image
        key={`${connection}|${local}`}
        accessibilityLabel={file.item.name}
        source={local ? { uri: copy } : originalSource(session, data)}
        // The thumbnail shows at once, and stays if there is nothing better.
        placeholder={thumb}
        placeholderContentFit="contain"
        contentFit="contain"
        cachePolicy={local ? "memory" : "disk"}
        // Full resolution, so zooming in shows detail.
        allowDownscaling={false}
        transition={0}
        onLoad={({ source }) => onLoaded(source.width && source.height ? source.width / source.height : null)}
        onError={() => {
          if (local) return;
          setFailed(connection);
          if (!away) onFailed();
        }}
        style={StyleSheet.absoluteFill}
      />
    );
  },
  (a, b) =>
    a.session === b.session &&
    a.data === b.data &&
    a.connection === b.connection &&
    a.away === b.away &&
    a.copy === b.copy &&
    a.savedThumb === b.savedThumb,
);

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  fill: { flex: 1 },
  bottom: { paddingHorizontal: 12, gap: 8 },
  offline: { backgroundColor: "rgba(14,14,14,0.75)", borderRadius: 10, padding: 8 },
  offlineText: { color: ON_STAGE, textAlign: "center" },
});
