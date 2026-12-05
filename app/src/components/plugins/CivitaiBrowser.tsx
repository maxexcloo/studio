// Civitai: models, media or the saved models in a grid under the filter chips. A model opens its
// versions; an image opens its prompt, with Recreate and Describe Image.
import { useLocalSearchParams } from "expo-router";
import { type ReactNode, useState } from "react";
import { Linking, ScrollView, StyleSheet, View } from "react-native";

import {
  civitaiThumb,
  coverOf,
  type CivitaiFilters,
  type CivitaiItem,
  type CivitaiModel,
  initialCivitai,
  metaOf,
  text,
  typeLabel,
  useBaseModels,
  useCivitaiBookmarks,
  useCivitaiMedia,
  useCivitaiModels,
  useSavedModels,
} from "@/data/civitai";
import { useMe } from "@/data/settings";
import { useSettled } from "@/data/settled";
import { Header } from "@/ui/Header";
import { MediaGrid } from "@/ui/MediaGrid";
import { MediaTile } from "@/ui/MediaTile";
import { Menu } from "@/ui/Menu";
import { Screen } from "@/ui/Screen";
import { Segmented } from "@/ui/Segmented";
import type { Action } from "@/ui/types";
import { useDensity } from "@/ui/useDensity";
import { usePhone } from "@/ui/useWide";

import { civitaiChips, firstSort } from "./civitaiFilters";
import { composeFrom } from "./compose";
import { ListState, nextPageOf } from "./states";

const SHOWS = [
  { label: "Models", value: "models" },
  { label: "Images", value: "media" },
  { label: "Saved", value: "saved" },
];

const open = (url: string): Action => ({
  icon: "share",
  key: "open",
  onPress: () => void Linking.openURL(url),
  title: "Open on Civitai",
});

export default function CivitaiBrowser() {
  const params = useLocalSearchParams<{ title?: string; version?: string }>();
  const me = useMe().data;
  const density = useDensity();
  const phone = usePhone();
  const [filters, setFilters] = useState<CivitaiFilters>(() =>
    params.version
      ? { ...initialCivitai, show: "media", sort: firstSort("media"), version: params.version }
      : initialCivitai,
  );
  const q = useSettled(filters.q);
  const query = { ...filters, q };
  const models = useCivitaiModels(query, filters.show === "models");
  const media = useCivitaiMedia(query, filters.show === "media");
  const saved = useSavedModels(filters.show === "saved");
  const bookmarks = useCivitaiBookmarks();
  const bases = useBaseModels();
  const change = (next: Partial<CivitaiFilters>) =>
    setFilters((previous) => ({ ...previous, ...next }));
  const heading = SHOWS.find((show) => show.value === filters.show)!.label;
  const chips = civitaiChips(filters, change, bases, !!me?.access.features?.uncensoredModels);

  const header = (
    <View style={[styles.controls, { paddingHorizontal: phone ? 12 : 20 }]}>
      {!filters.version && (
        <Segmented
          label="Show"
          onChange={(show) =>
            change({
              kind: "",
              show: show as CivitaiFilters["show"],
              sort: firstSort(show as never),
            })
          }
          options={SHOWS}
          value={filters.show}
        />
      )}
      {chips.length > 0 && (
        <ScrollView contentContainerStyle={styles.chips} horizontal>
          {chips.map((chip) => (
            <Menu key={chip.label} {...chip} />
          ))}
        </ScrollView>
      )}
    </View>
  );

  const modelTile = (model: CivitaiModel) => {
    const cover = coverOf(model);
    const isSaved = bookmarks.saved("model", model.id);
    return (
      <MediaTile
        actions={[
          {
            icon: "bookmark",
            key: "save",
            onPress: () => bookmarks.toggle.mutate({ id: model.id, kind: "model", saved: isSaved }),
            title: isSaved ? "Remove from Saved" : "Save",
          },
          open(`https://civitai.com/models/${model.id}`),
        ]}
        badge={typeLabel(model.type)}
        href={{
          params: { id: String(model.id), kind: "models" },
          pathname: "/civitai/[kind]/[id]",
        }}
        media={{
          id: String(model.id),
          kind: "image",
          thumb: cover ? civitaiThumb(cover.url) : "",
          title: model.name,
        }}
        style={StyleSheet.absoluteFill}
      />
    );
  };

  const mediaTile = (item: CivitaiItem) => {
    const meta = metaOf(item);
    const prompt = text(meta.prompt);
    return (
      <MediaTile
        actions={[
          ...(prompt
            ? [
                {
                  icon: "vary" as const,
                  key: "recreate",
                  onPress: () => composeFrom(prompt, text(meta.negativePrompt)),
                  title: "Recreate",
                },
              ]
            : []),
          open(item.source),
        ]}
        href={{ params: { id: String(item.id), kind: "media" }, pathname: "/civitai/[kind]/[id]" }}
        media={{
          id: String(item.id),
          kind: item.kind === "video" ? "video" : "image",
          thumb: civitaiThumb(item.url),
          title: prompt || item.username,
        }}
        style={StyleSheet.absoluteFill}
      />
    );
  };

  const reset = () => setFilters({ ...initialCivitai, show: filters.show, sort: filters.sort });
  const grid = <T,>(
    list: Parameters<typeof ListState>[0]["list"] & { items: T[] },
    noun: string,
    render: (item: T) => ReactNode,
    keyOf: (item: T) => string,
    more?: () => void,
  ) => (
    <MediaGrid<T>
      columns={density.value}
      empty={<ListState list={list} noun={noun} onClear={filters.q ? reset : undefined} />}
      header={header}
      keyOf={keyOf}
      onColumnsChange={density.onChange}
      onEndReached={more}
      renderItem={render}
      sections={list.items.length ? [{ items: list.items, key: noun, title: heading }] : []}
    />
  );

  return (
    <Screen>
      <Header
        search={{
          onChange: (value) => change({ q: value }),
          placeholder: filters.show === "models" ? "Search Models" : "Search Prompts",
          value: filters.q,
        }}
        title={params.title ?? "Civitai"}
      />
      {filters.show === "models"
        ? grid(models, "models", modelTile, (model) => String(model.id), nextPageOf(models))
        : filters.show === "media"
          ? grid(media, "images", mediaTile, (item) => String(item.id), nextPageOf(media))
          : grid(
              { ...saved, isPending: saved.isPending && saved.fetchStatus !== "idle" },
              "saved models",
              modelTile,
              (model) => String(model.id),
            )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  chips: { gap: 8, paddingVertical: 4 },
  controls: { alignSelf: "center", gap: 12, maxWidth: 1600, paddingTop: 12, width: "100%" },
});
