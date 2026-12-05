// Gallery: every piece by day, with Images, Videos, Sets and Trash as views inside it, search,
// rating filters, density and Photos-style selection.
import * as ImagePicker from "expo-image-picker";
import { useState } from "react";
import { StyleSheet } from "react-native";
import { useMediaList } from "studio-web";

import { useMediaActions } from "@/actions";
import { PromptDock } from "@/components/PromptDock";
import { SetTile } from "@/components/SetTile";
import {
  filterOf,
  type GalleryState,
  importFiles,
  initialGallery,
  type RatingFilter,
  useCount,
  useSets,
  useSettled,
  type View,
  viewerParams,
} from "@/data/gallery";
import { byDay, type MediaItem, ratingOf, tileOf, timeLabel } from "@/data/media";
import { Empty } from "@/ui/Empty";
import { notify } from "@/ui/feedback";
import { MediaGrid, useDensity } from "@/ui/MediaGrid";
import { MediaTile } from "@/ui/MediaTile";
import { Toolbar } from "@/ui/Toolbar";
import type { Action, IconName } from "@/ui/types";

const VIEWS: [View, string, IconName][] = [
  ["all", "Gallery", "gallery"],
  ["image", "Images", "image"],
  ["video", "Videos", "video"],
  ["sets", "Sets", "compare"],
  ["trash", "Trash", "trash"],
];
const RATINGS: [RatingFilter, string][] = [
  ["all", "Any Rating"],
  ["like", "Liked"],
  ["dislike", "Disliked"],
];
const NOUNS: Record<View, string> = {
  all: "Items",
  image: "Images",
  sets: "Sets",
  trash: "Items",
  video: "Videos",
};

async function pickImport() {
  const picked = await ImagePicker.launchImageLibraryAsync({
    allowsMultipleSelection: true,
    mediaTypes: ["images", "videos"],
  });
  if (!picked.assets?.length) return;
  const files = picked.assets.map((asset, index) => ({
    ...(asset.file ? { file: asset.file } : {}),
    name: asset.fileName ?? `Import ${index + 1}`,
    type: asset.mimeType ?? (asset.type === "video" ? "video/mp4" : "image/jpeg"),
    uri: asset.uri,
  }));
  const failed = await importFiles(files).catch(() => files.map((file) => file.name));
  if (failed.length) notify(`Could not import ${failed.join(", ")}`, "warning");
}

export default function Gallery() {
  const density = useDensity();
  const actions = useMediaActions();
  const [state, setState] = useState<GalleryState>(initialGallery);
  const query = useSettled(state.query);
  const filter = filterOf({ ...state, query });
  const showSets = state.view === "sets" && !state.set;
  const list = useMediaList(filter);
  const sets = useSets();
  const total = useCount(filter);
  const [selected, setSelected] = useState<ReadonlySet<number> | null>(null);
  const change = (next: Partial<GalleryState>) => {
    setSelected(null);
    setState((previous) => ({ ...previous, ...next }));
  };
  const trash = state.view === "trash";
  const noun = NOUNS[state.view];
  const filtered = state.query !== "" || state.rating !== "all" || state.view !== "all";

  const toggle = (id: number) =>
    setSelected((previous) => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const picked = list.items.filter((item) => selected?.has(item.id));
  const done = () => setSelected(null);
  const selectionActions: Action[] = trash
    ? [
        {
          icon: "undo",
          key: "restore",
          onPress: () => actions.restoreAll(picked, done),
          title: "Restore",
        },
        {
          destructive: true,
          icon: "trash",
          key: "purge",
          onPress: () => void actions.purge(picked, done),
          title: "Delete",
        },
      ]
    : [
        { icon: "like", key: "like", onPress: () => (actions.like(picked), done()), title: "Like" },
        {
          destructive: true,
          icon: "trash",
          key: "delete",
          onPress: () => void actions.remove(picked, done),
          title: "Delete",
        },
      ];

  const source = showSets ? sets : list;
  const empty = source.isPending ? null : source.isError ? (
    <Empty
      action={{ key: "retry", onPress: () => void source.refetch(), title: "Retry" }}
      failed
      title={`Could not load ${noun.toLowerCase()}.`}
    />
  ) : (
    <Empty
      action={
        filtered
          ? { key: "clear", onPress: () => change(initialGallery), title: "Clear Filters" }
          : undefined
      }
      icon="gallery"
      title={`No ${noun.toLowerCase()}.`}
    />
  );
  const count = showSets
    ? `${sets.items.length}${sets.hasNextPage ? "+" : ""} Sets`
    : total === undefined
      ? undefined
      : `${total} ${total === 1 ? noun.replace(/s$/, "") : noun}`;
  const more = () => {
    if (source.hasNextPage && !source.isFetchingNextPage) void source.fetchNextPage();
  };

  const toolbar = (
    <Toolbar
      actions={[
        { icon: "import", key: "import", onPress: () => void pickImport(), title: "Import" },
        ...(showSets
          ? []
          : [
              {
                icon: "select" as const,
                key: "select",
                onPress: () => setSelected(new Set()),
                title: "Select",
              },
            ]),
      ]}
      count={count}
      density={density}
      filter={{
        actions: [
          ...RATINGS.map(([value, title]) => ({
            key: value,
            onPress: () => change({ rating: value }),
            selected: state.rating === value,
            title,
          })),
          {
            icon: "sort",
            key: "sort",
            onPress: () => change({ newest: !state.newest }),
            title: state.newest ? "Oldest First" : "Newest First",
          },
        ],
        icon: "filter",
        label: "Filter",
      }}
      search={{
        onChange: (text) => change({ query: text }),
        placeholder: "Search",
        value: state.query,
      }}
      segmented={{
        label: "View",
        onChange: (value) => change({ set: undefined, view: value as View }),
        options: VIEWS.map(([value, label, icon]) => ({ icon, label, value })),
        value: state.view,
      }}
      selection={
        selected ? { actions: selectionActions, count: selected.size, onCancel: done } : undefined
      }
      space="gallery"
      title={state.set ? "Set" : undefined}
    />
  );

  if (showSets)
    return (
      <MediaGrid
        columns={density.value}
        empty={empty}
        header={toolbar}
        keyOf={(set) => set.id}
        onColumnsChange={density.onChange}
        onEndReached={more}
        renderItem={(set) => (
          <SetTile
            onOpen={() => change({ set: set.id })}
            set={set}
            style={StyleSheet.absoluteFill}
          />
        )}
        sections={sets.items.length ? [{ items: sets.items, key: "sets", title: "Sets" }] : []}
      />
    );

  return (
    <>
      <MediaGrid<MediaItem>
        columns={density.value}
        empty={empty}
        header={toolbar}
        keyOf={(item) => String(item.id)}
        onColumnsChange={density.onChange}
        onEndReached={more}
        renderItem={(item) => (
          <MediaTile
            actions={actions.mediaActions(item)}
            badge={timeLabel(item.createdAt)}
            href={{ params: viewerParams(item.id, filter), pathname: "/viewer/[id]" }}
            media={tileOf(item)}
            onRate={trash ? undefined : (value) => actions.rate(item, value)}
            rating={ratingOf(item)}
            selection={
              selected
                ? { onToggle: () => toggle(item.id), selected: selected.has(item.id) }
                : undefined
            }
            style={StyleSheet.absoluteFill}
            zoom={String(item.id)}
          />
        )}
        sections={byDay(list.items)}
      />
      {!selected && <PromptDock />}
    </>
  );
}
