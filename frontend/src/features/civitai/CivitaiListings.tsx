import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { type CivitaiItem, civitaiQueries } from "studio-web/civitai";

import { BrowserGrid } from "../gallery/BrowserGrid";
import {
  type CivitaiPage,
  type CivitaiSearch,
  civitaiFilterCount,
  civitaiModelTypes,
  civitaiPath,
} from "./civitai";
import { CivitaiMedia } from "./CivitaiMedia";
import {
  count,
  coverOf,
  metaOf,
  mediaQuery,
  modelsQuery,
  picture,
  reactionsOf,
  recipeOf,
  text,
} from "./items";

const typeLabel = (value: string) =>
  civitaiModelTypes.find((type) => type.value === value.toLowerCase())?.label.replace(/s$/, "") ??
  (value === "LORA" ? "LoRA" : value);
const matches = (needle: string, values: (string | undefined)[]) =>
  !needle || values.some((value) => value?.toLowerCase().includes(needle));

/** The media listing a page shows, shared by the browser's selection and its grid. */
export function useCivitaiMedia(page: CivitaiSearch, needle: string, enabled: boolean) {
  const listing = useInfiniteQuery({ ...civitaiQueries.media(mediaQuery(page)), enabled });
  const items = (listing.data?.pages.flatMap((result) => result.items ?? []) ?? []).filter((item) =>
    matches(needle, [item.username, recipeOf(item)?.prompt, text(metaOf(item).Model)]),
  );
  return { listing, items };
}

export function CivitaiModels({
  page,
  needle,
  columns,
  positions,
  onPage,
}: {
  page: CivitaiSearch;
  needle: string;
  columns: number;
  positions: Map<string, number>;
  onPage: (page: CivitaiPage) => void;
}) {
  const listing = useInfiniteQuery(civitaiQueries.models(modelsQuery(page)));
  const items = (listing.data?.pages.flatMap(({ items }) => items ?? []) ?? []).filter((model) =>
    matches(needle, [
      model.name,
      model.creator?.username,
      model.modelVersions?.[0]?.baseModel,
      typeLabel(model.type),
    ]),
  );
  return (
    <BrowserGrid
      label="Models"
      columns={columns}
      manualPaging={Boolean(needle)}
      listing={listing}
      results={civitaiPath(page)}
      positions={positions}
      empty={
        needle
          ? "No matches in loaded results."
          : page.query || civitaiFilterCount(page)
            ? "No matching models."
            : "No models."
      }
      tiles={items.map((model) => ({
        key: model.id,
        label: model.name,
        picture: coverOf(model),
        title: model.name,
        detail: [
          model.installed && "Installed",
          typeLabel(model.type),
          model.modelVersions?.[0]?.baseModel,
          model.stats && `${count.format(model.stats.downloadCount)} ↓`,
        ]
          .filter(Boolean)
          .join(" · "),
      }))}
      onOpen={(index) => onPage({ view: "model", id: items[index]!.id, ratings: page.ratings })}
    />
  );
}

export function CivitaiMediaListing({
  page,
  media,
  needle,
  columns,
  positions,
  selected,
  importing,
  onToggle,
  onPage,
}: {
  page: CivitaiSearch;
  media: ReturnType<typeof useCivitaiMedia>;
  needle: string;
  columns: number;
  positions: Map<string, number>;
  selected?: Set<number>;
  importing: boolean;
  onToggle: (id: number) => void;
  onPage: (page: CivitaiPage) => void;
}) {
  const { items, listing } = media;
  const label = page.view === "videos" ? "Videos" : "Images";
  const [openId, setOpenId] = useState<number>();
  const opened = items.findIndex(({ id }) => id === openId);
  const tileName = (item: CivitaiItem) => `${label.slice(0, -1)} by ${item.username || "Unknown"}`;
  return (
    <>
      <BrowserGrid
        label={label}
        columns={columns}
        listing={listing}
        results={civitaiPath(page)}
        positions={positions}
        manualPaging={Boolean(needle)}
        empty={
          needle
            ? "No matches in loaded results."
            : page.username || civitaiFilterCount(page)
              ? `No matching ${label.toLowerCase()}.`
              : `No ${label.toLowerCase()}.`
        }
        tiles={items.map((item) => ({
          key: item.id,
          label: tileName(item),
          picture: picture(item),
          title: item.username || "Unknown",
          detail: [
            item.stats && `♥ ${count.format(reactionsOf(item.stats))}`,
            item.baseModel ?? text(metaOf(item).Model),
          ]
            .filter(Boolean)
            .join(" · "),
        }))}
        selected={selected}
        selectingDisabled={importing}
        onOpen={(index) => (selected ? onToggle(items[index]!.id) : setOpenId(items[index]!.id))}
      />
      {opened >= 0 && (
        <CivitaiMedia
          item={items[opened]!}
          previous={items[opened - 1]}
          next={items[opened + 1]}
          onMove={setOpenId}
          onPage={(target) => {
            setOpenId(undefined);
            onPage(target);
          }}
          onClose={() => setOpenId(undefined)}
        />
      )}
    </>
  );
}
