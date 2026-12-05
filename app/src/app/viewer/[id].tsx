// The one viewer: Gallery and Create open it on the list a tile came from (the route carries that
// list's filter), so it pages the cached list. A lone item shows its versions in the strip.
import { useQuery } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { queries, useMediaItem, useMediaList } from "studio-web";

import { detailRows } from "@/components/viewerDetails";
import { useViewerItem } from "@/components/viewerItem";
import { useViewerIterate } from "@/components/viewerIterate";
import { useViewerKeys } from "@/components/viewerKeys";
import { usePromptTools } from "@/compose/assistant";
import { type MediaItem, viewerItemOf } from "@/data/media";
import { filterFromParams } from "@/data/viewerFilter";
import { DetailList } from "@/ui/DetailList";
import { Empty } from "@/ui/Empty";
import { Loading } from "@/ui/Loading";
import { Screen } from "@/ui/Screen";
import { Viewer } from "@/ui/Viewer";

const close = () => (router.canGoBack() ? router.back() : router.replace("/gallery"));

/** Lists carry no timing; the single item does, so Details reads it once open. */
function Details({ item }: { item: MediaItem }) {
  const full = useMediaItem(item.id).data;
  return <DetailList rows={detailRows(full?.id === item.id ? full : item)} />;
}

export default function ViewerScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const id = Number(params.id);
  const list = useMediaList(filterFromParams(params));
  const single = useMediaItem(id);
  const listed = list.items.some((each) => each.id === id);
  const versions = useQuery({
    ...queries.versions(id),
    enabled: !list.isPending && list.items.length <= 1,
  });
  const lone = single.data ? [single.data] : [];
  const items: MediaItem[] = listed && list.items.length > 1 ? list.items : (versions.data ?? lone);
  const index = Math.max(
    0,
    items.findIndex((each) => each.id === id),
  );
  const item = items[index] ?? single.data;
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [edited, setEdited] = useState<{ id: number; prompt: string }>();
  const prompt = edited && edited.id === item?.id ? edited.prompt : (item?.prompt ?? "");
  const itemActions = useViewerItem(close);
  const iterate = useViewerIterate(close);
  const [promptFocus, setPromptFocus] = useState(0);
  useViewerKeys({
    actions: item ? itemActions.actions(item) : [],
    iterate: item && !item.deletedAt ? iterate.actions(item, prompt) : [],
    onPrompt: () => setPromptFocus((count) => count + 1),
  });
  const tools = usePromptTools(
    item?.model ?? "",
    prompt,
    (text) => item && setEdited({ id: item.id, prompt: text }),
  );
  // The viewer opens once the list it pages is known; background refetches keep it mounted.
  if (list.isPending || versions.isLoading || (!item && single.isLoading))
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
      actions={itemActions.actions(item)}
      details={<Details item={item} />}
      detailsOpen={detailsOpen}
      index={index}
      items={items.map(viewerItemOf)}
      iterate={item.deletedAt ? [] : iterate.actions(item, prompt)}
      onClose={close}
      onDetailsOpenChange={setDetailsOpen}
      onIndexChange={(next) => {
        const target = items[next];
        if (target) router.setParams({ id: String(target.id) });
        if (next >= items.length - 3 && list.hasNextPage && !list.isFetchingNextPage)
          void list.fetchNextPage();
      }}
      onPrompt={(text) => iterate.rerun(item, text)}
      onPromptChange={(text) => setEdited({ id: item.id, prompt: text })}
      prompt={prompt}
      promptFocusRequest={promptFocus}
      tools={tools.length ? { actions: tools, icon: "ai", label: "AI for Prompt" } : undefined}
    />
  );
}
