// The one viewer: Gallery and Create open it on the list a tile came from (the route carries that
// list's filter), so it pages the cached list; the strip can switch to the item's set or versions.
import { router, useLocalSearchParams } from "expo-router";
import { useRef, useState } from "react";
import { useMediaItem } from "studio-web";

import { detailRows } from "@/components/viewerDetails";
import { useViewerItem } from "@/components/viewerItem";
import { useViewerItems } from "@/components/viewerItems";
import { useViewerIterate } from "@/components/viewerIterate";
import { useViewerKeys } from "@/components/viewerKeys";
import { usePromptTools } from "@/compose/assistant";
import { useMarkViewed } from "@/data/marks";
import { type MediaItem, viewerItemOf } from "@/data/media";
import { rememberVideoMuted, videoMuted } from "@/data/videoMute";
import { DetailList } from "@/ui/DetailList";
import { Empty } from "@/ui/Empty";
import { Loading } from "@/ui/Loading";
import { Screen } from "@/ui/Screen";
import type { ZoomLevel } from "@/ui/types";
import { Viewer } from "@/ui/Viewer";

const close = () => (router.canGoBack() ? router.back() : router.replace("/gallery"));

/** Lists carry no timing; the single item does, so Details reads it once open. */
function Details({ item }: { item: MediaItem }) {
  const full = useMediaItem(item.id).data;
  return <DetailList rows={detailRows(full?.id === item.id ? full : item)} />;
}

export default function ViewerScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const { index, item, items, near, pending, single, source, strip } = useViewerItems(
    params,
    Number(params.id),
  );
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [edited, setEdited] = useState<{ id: number; prompt: string }>();
  const [muted, setMuted] = useState(videoMuted);
  const [zoom, setZoom] = useState<{ level: ZoomLevel; seq: number }>();
  const playbackRef = useRef(0);
  useMarkViewed(item);
  const prompt = edited && edited.id === item?.id ? edited.prompt : (item?.prompt ?? "");
  const itemActions = useViewerItem(close, playbackRef);
  const iterate = useViewerIterate(close);
  const [promptFocus, setPromptFocus] = useState(0);
  useViewerKeys({
    actions: item ? itemActions.actions(item) : [],
    iterate: item && !item.deletedAt ? iterate.actions(item, prompt) : [],
    onPrompt: () => setPromptFocus((count) => count + 1),
    onZoom: (level) => setZoom((last) => ({ level, seq: (last?.seq ?? 0) + 1 })),
  });
  const tools = usePromptTools(
    item?.model ?? "",
    prompt,
    (text) => item && setEdited({ id: item.id, prompt: text }),
  );
  // The viewer opens once the list it pages is known; background refetches keep it mounted.
  if (pending)
    return (
      <Screen centred>
        <Loading />
      </Screen>
    );
  if (!item)
    return (
      <Screen centred>
        <Empty
          action={{ key: "retry", onPress: () => void single.refetch(), title: "Retry" }}
          failed
          secondary={{ key: "close", onPress: close, title: "Close" }}
          title={single.isError ? "Could not load this item." : "This item is gone."}
        />
      </Screen>
    );

  return (
    <Viewer
      // A new source is a new set of pages, which the viewer opens afresh.
      key={source}
      actions={itemActions.actions(item)}
      details={<Details item={item} />}
      detailsOpen={detailsOpen}
      index={index}
      items={items.map(viewerItemOf)}
      iterate={item.deletedAt ? [] : iterate.actions(item, prompt)}
      muted={muted}
      onClose={close}
      onDetailsOpenChange={setDetailsOpen}
      onIndexChange={(next) => {
        const target = items[next];
        if (target) router.setParams({ id: String(target.id) });
        near(next);
      }}
      onMutedChange={(next) => {
        setMuted(next);
        rememberVideoMuted(next);
      }}
      onPrompt={(text) => iterate.rerun(item, text)}
      onPromptChange={(text) => setEdited({ id: item.id, prompt: text })}
      playbackRef={playbackRef}
      prompt={prompt}
      promptFocusRequest={promptFocus}
      strip={strip}
      status={tools.status ?? iterate.status}
      tools={
        tools.tools.length
          ? { actions: tools.tools, icon: "ai", label: "AI for Prompt" }
          : undefined
      }
      zoomRequest={zoom}
    />
  );
}
