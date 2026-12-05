// The one viewer: Gallery and Create open it on the list a tile came from (the route carries that
// list's filter), so it pages the cached list. A lone item shows its versions in the strip.
import { useQuery } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { queries, useMediaItem, useMediaList } from "studio-web";
import type { JSONValue } from "studio-web/types";

import { useMediaActions } from "@/actions";
import { useIterate } from "@/components/iterate";
import { usePromptTools } from "@/compose/assistant";
import { filterFromParams } from "@/data/gallery";
import { dayLabel, type MediaItem, timeLabel, viewerItemOf } from "@/data/media";
import { colours, type } from "@/theme";
import { Empty } from "@/ui/Empty";
import { Loading } from "@/ui/Loading";
import { Viewer } from "@/ui/Viewer";

const close = () => (router.canGoBack() ? router.back() : router.replace("/gallery"));

/** Generation settings worth showing, by their Radiance names. */
const SETTINGS: [string, string][] = [
  ["size", "Size"],
  ["num_inference_steps", "Steps"],
  ["guidance_scale", "Guidance"],
  ["sampler", "Sampler"],
  ["seconds", "Length"],
  ["negative_prompt", "Negative Prompt"],
  ["seed", "Seed"],
];

function Details({ item }: { item: MediaItem }) {
  const params = (item.params ?? {}) as Record<string, JSONValue>;
  const rows: [string, string][] = [
    ["Prompt", item.prompt],
    ["Made", `${timeLabel(item.createdAt)}, ${dayLabel(item.createdAt)}`],
    ["Model", item.model],
    ["Dimensions", `${item.width} × ${item.height}`],
    ...SETTINGS.flatMap(([key, label]): [string, string][] =>
      params[key] === undefined || params[key] === "" ? [] : [[label, String(params[key])]],
    ),
  ];
  return (
    <View style={styles.details}>
      {rows
        .filter(([, value]) => value)
        .map(([label, value]) => (
          <View key={label} style={styles.row}>
            <Text style={styles.label}>{label}</Text>
            <Text selectable style={styles.value}>
              {value}
            </Text>
          </View>
        ))}
    </View>
  );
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
  const { deleteAction, rateAction, restoreAction, shareAction } = useMediaActions();
  const iterate = useIterate(close);
  const tools = usePromptTools(
    item?.model ?? "",
    prompt,
    (text) => item && setEdited({ id: item.id, prompt: text }),
  );
  // The viewer opens once the list it pages is known; background refetches keep it mounted.
  if (list.isPending || versions.isLoading || (!item && single.isLoading))
    return (
      <View style={styles.screen}>
        <Loading />
      </View>
    );
  if (!item)
    return (
      <View style={styles.screen}>
        <Empty
          action={{ key: "retry", onPress: () => void single.refetch(), title: "Retry" }}
          failed
          secondary={{ key: "close", onPress: close, title: "Close" }}
          title={single.isError ? "Could not load this item." : "This item is gone."}
        />
      </View>
    );

  const actions = item.deletedAt
    ? [restoreAction(item), deleteAction(item, close)]
    : [
        shareAction(item),
        rateAction(item, "like"),
        rateAction(item, "dislike"),
        deleteAction(item, close),
      ];
  return (
    <Viewer
      actions={actions}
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
      tools={tools.length ? { actions: tools, icon: "ai", label: "AI for Prompt" } : undefined}
    />
  );
}

const styles = StyleSheet.create({
  screen: { backgroundColor: colours.background, flex: 1, justifyContent: "center" },
  details: { paddingBottom: 24, paddingHorizontal: 16 },
  label: { ...type.footnote, color: colours.muted },
  row: {
    borderTopColor: colours.border,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 2,
    paddingVertical: 10,
  },
  value: { ...type.subheadline, color: colours.text },
});
