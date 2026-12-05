// Gallery: every piece by day, with views (Images, Videos, Uploads, Review, Comparisons, Sets and
// Trash), search, filters with counts, every order, a date scrubber, Similar, failed runs among
// the media, and Photos-style selection.
import { useQuery } from "@tanstack/react-query";
import { useIsFocused } from "expo-router";
import { useState } from "react";
import { StyleSheet } from "react-native";
import { queries, useMediaList } from "studio-web";

import { useMediaActions } from "@/actions";
import {
  dateMenu,
  filterMenu,
  similarAction,
  sortLabel,
  sortMenu,
  strictnessMenu,
} from "@/components/galleryFilters";
import { importMenu } from "@/components/galleryImport";
import { useGalleryKeys } from "@/components/galleryKeys";
import { useGallerySelection } from "@/components/gallerySelection";
import { useGalleryViews } from "@/components/galleryViews";
import { reportOutcomes } from "@/components/outcomes";
import { PromptDock } from "@/components/PromptDock";
import { SetTile } from "@/components/SetTile";
import { UnfinishedWorkRow } from "@/components/UnfinishedWorkRow";
import { byDate, filterOf, useSets, useTimeline } from "@/data/gallery";
import { type Entry, entriesOf, sectionsOf } from "@/data/galleryEntries";
import { ratingOf, tileOf, timeLabel, titleOf } from "@/data/media";
import { useFailedJobs, useQueue } from "@/data/queue";
import { useSettled } from "@/data/settled";
import { viewerParams } from "@/data/viewerFilter";
import {
  changeGallery,
  filterCount,
  type GalleryState,
  galleryStore,
  initialGallery,
  type View,
} from "@/state/gallery";
import { Empty } from "@/ui/Empty";
import { Loading } from "@/ui/Loading";
import { MediaGrid } from "@/ui/MediaGrid";
import { MediaTile } from "@/ui/MediaTile";
import { Toolbar } from "@/ui/Toolbar";
import type { Action, IconName } from "@/ui/types";
import { useDensity } from "@/ui/useDensity";

const VIEWS: [View, string, IconName][] = [
  ["all", "Gallery", "gallery"],
  ["image", "Images", "image"],
  ["video", "Videos", "video"],
  ["uploads", "Uploads", "upload"],
  ["review", "Review", "flag"],
  ["comparisons", "Comparisons", "compare"],
  ["sets", "Sets", "compare"],
  ["trash", "Trash", "trash"],
];
const NOUNS: Record<View, string> = {
  all: "Items",
  comparisons: "Items",
  image: "Images",
  review: "Items",
  sets: "Sets",
  trash: "Items",
  uploads: "Uploads",
  video: "Videos",
};

/** Failed runs show only in the plain views, since no filter applies to them. */
const showsFailed = (state: GalleryState) =>
  (state.view === "all" || state.view === "image" || state.view === "video") &&
  !state.collection &&
  !state.set &&
  !state.query.trim() &&
  filterCount(state) === 0 &&
  byDate(state);

export default function Gallery() {
  const density = useDensity();
  const actions = useMediaActions();
  const { retry } = useQueue();
  const state = galleryStore.useValue();
  const query = useSettled(state.query);
  const filter = filterOf({ ...state, query });
  const showSets = state.view === "sets" && !state.set;
  // Sets and the media list each load only while shown.
  const list = useMediaList(filter, { enabled: !showSets });
  const sets = useSets(showSets);
  const timeline = useTimeline(filter, !showSets && !state.similar);
  const failedRuns = useFailedJobs().jobs.filter(
    (job) => state.view === "all" || job.kind === state.view,
  );
  const entries = entriesOf(list.items, showsFailed(state) ? failedRuns : [], {
    complete: !list.hasNextPage,
    oldest: state.sort === "oldest",
  });
  const change = changeGallery;
  const views = useGalleryViews(state, galleryStore.set);
  const trash = state.view === "trash";
  const preferences = useQuery(queries.preferences()).data;
  const selection = useGallerySelection({
    actions,
    addToCollection: views.addToCollection,
    entries,
    scope: JSON.stringify(filter),
    trash,
  });
  const [searchFocus, setSearchFocus] = useState(0);
  useGalleryKeys({
    active: useIsFocused() && !showSets,
    onEscape: selection.selected ? selection.end : undefined,
    onSearch: () => setSearchFocus((count) => count + 1),
    onSelectAll: selection.selectAll,
  });
  const noun = NOUNS[state.view];
  const filtered =
    state.query !== "" ||
    filterCount(state) > 0 ||
    state.view !== "all" ||
    !!state.collection ||
    !!state.similar;

  const source = showSets ? sets : list;
  const empty = source.isPending ? (
    <Loading />
  ) : source.isError ? (
    <Empty
      action={{ key: "retry", onPress: () => void source.refetch(), title: "Retry" }}
      failed
      title={state.similar ? source.error.message : `Could not load ${noun.toLowerCase()}.`}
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
  const total = source.isError
    ? undefined
    : state.similar
      ? list.items.length + (list.hasNextPage ? 1 : 0)
      : showSets
        ? sets.items.length
        : timeline.total;
  const count =
    total === undefined
      ? undefined
      : `${total}${(showSets ? sets : list).hasNextPage && (showSets || state.similar) ? "+" : ""} ${
          showSets ? "Sets" : total === 1 ? noun.replace(/s$/, "") : noun
        }`;
  const more = () => {
    if (source.hasNextPage && !source.isFetchingNextPage) void source.fetchNextPage();
  };

  const closeSimilar: Action = {
    icon: "close",
    key: "close-similar",
    onPress: () => change({ similar: undefined }),
    title: "Show All",
  };
  const toolbar = (
    <Toolbar
      actions={[
        ...(state.similar ? [closeSimilar] : []),
        ...(showSets ? [] : [selection.selectAction]),
      ]}
      count={count}
      density={density}
      filter={showSets ? undefined : filterMenu(state)}
      menus={[
        ...(showSets || state.similar ? [] : [sortMenu(state)]),
        ...(!showSets && byDate(state) && timeline.months.length > 1
          ? [dateMenu(state, timeline.months)]
          : []),
        ...(state.similar ? [strictnessMenu(state.similar)] : []),
        importMenu,
      ]}
      search={{
        focusRequest: searchFocus,
        onChange: (text) => change({ query: text }),
        placeholder: "Search",
        value: state.query,
      }}
      segmented={{
        label: "View",
        onChange: (value) =>
          views.choose(value) ||
          change({
            collection: undefined,
            set: undefined,
            similar: undefined,
            view: value as View,
          }),
        options: [
          ...VIEWS.map(([value, label, icon]) => ({ icon, label, value })),
          ...views.options,
        ],
        value: views.value,
      }}
      selection={selection.selection}
      space="gallery"
      title={state.set ? "Set" : state.similar ? "Similar" : undefined}
      viewActions={views.viewActions}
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

  const pick = (entry: Entry) =>
    selection.selected
      ? {
          onToggle: () => selection.toggle(entry.key),
          selected: selection.selected.has(entry.key),
        }
      : undefined;
  const retryRun = (id: number) =>
    retry.mutate([id], { onSuccess: (outcomes) => void reportOutcomes(outcomes, 1, "retried") });

  return (
    <>
      <MediaGrid<Entry>
        columns={density.value}
        empty={empty}
        header={
          <>
            {toolbar}
            {!trash && <UnfinishedWorkRow work={preferences?.galleryWork} />}
          </>
        }
        keyOf={(entry) => entry.key}
        onColumnsChange={density.onChange}
        onEndReached={more}
        renderItem={(entry) =>
          entry.type === "failed" ? (
            <MediaTile
              actions={[
                {
                  icon: "retry",
                  key: "retry",
                  onPress: () => retryRun(entry.job.id),
                  title: "Retry",
                },
              ]}
              badge={timeLabel(entry.createdAt)}
              selection={pick(entry)}
              status={{
                failed: true,
                label: entry.job.error || "Generation failed",
                onRetry: () => retryRun(entry.job.id),
              }}
              style={StyleSheet.absoluteFill}
            />
          ) : (
            <MediaTile
              actions={[
                ...actions.mediaActions(entry.item),
                ...(trash ? [] : [similarAction(entry.item.id)]),
              ]}
              badge={timeLabel(entry.createdAt)}
              caption={
                preferences?.tileCaptions ? entry.item.caption || titleOf(entry.item) : undefined
              }
              href={{ params: viewerParams(entry.item.id, filter), pathname: "/viewer/[id]" }}
              media={tileOf(entry.item)}
              onRate={trash ? undefined : (value) => actions.rate(entry.item, value)}
              rating={ratingOf(entry.item)}
              selection={pick(entry)}
              style={StyleSheet.absoluteFill}
              zoom={String(entry.item.id)}
            />
          )
        }
        sections={sectionsOf(
          entries,
          byDate(state),
          state.similar ? "Similar Items" : sortLabel(state.sort),
        )}
      />
      {!selection.selected && <PromptDock />}
    </>
  );
}
