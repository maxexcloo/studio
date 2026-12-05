// Library records by kind, the models Radiance serves, and saving or deleting a record.
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { api, queries } from "studio-web";
import { type LibraryEntry, libraryQueries } from "studio-web/library";

import { useLoras } from "@/data/compose";
import { titleOf } from "@/data/media";
import type { IconName, Option, Tone } from "@/ui/types";

export type { LibraryEntry };

/** The kinds the Library plugin serves, in legacy's order, with who may see each. */
export const KINDS: {
  icon: IconName;
  kind: string;
  /** One record, as in "New Person" and "Delete Person". */
  noun: string;
  show?: "admin" | string;
  title: string;
}[] = [
  { icon: "image", kind: "presets", noun: "Preset", title: "Presets" },
  { icon: "bookmark", kind: "shared-presets", noun: "Shared Preset", title: "Shared Presets" },
  { icon: "ai", kind: "styles", noun: "Style", title: "Styles" },
  { icon: "details", kind: "guides", noun: "Guide", title: "Guides" },
  {
    icon: "compare",
    kind: "guide-bindings",
    noun: "Guide Binding",
    show: "admin",
    title: "Guide Bindings",
  },
  { icon: "lora", kind: "loras", noun: "LoRA", show: "loras", title: "LoRAs" },
  { icon: "person", kind: "people", noun: "Person", show: "characters", title: "People" },
  { icon: "options", kind: "templates", noun: "Template", title: "Templates" },
  { icon: "chat", kind: "instructions", noun: "Instruction", show: "admin", title: "Instructions" },
  {
    icon: "settings",
    kind: "profiles",
    noun: "Studio Model",
    show: "admin",
    title: "Studio Models",
  },
];

/** A kind's title and the noun for one of its records; models are Radiance's, outside KINDS. */
export function kindNames(kind: string) {
  const known = KINDS.find((each) => each.kind === kind);
  if (known) return known;
  return kind === "models"
    ? { noun: "Model", title: "Models" }
    : { noun: "Record", title: "Library" };
}

/** Kinds each account owns; every other kind is shared, which only administrators change. */
const PERSONAL = ["people", "presets"];

/** The kinds this account may open: administrators see all, features unlock the rest. */
export function useKinds() {
  const me = useQuery(queries.me()).data;
  const admin = me?.role === "administrator";
  const kinds = KINDS.filter(
    ({ show }) => !show || admin || (show !== "admin" && me?.access.features?.[show]),
  );
  const editable = (kind: string) => admin || PERSONAL.includes(kind);
  return { admin, editable, kinds };
}

/** What a Library form needs beyond its record. */
export type Need = "guides" | "images" | "loras" | "models";

export type FormContext = {
  guides: Option[];
  images: { id: number; title: string }[];
  /** The LoRAs Radiance offers for the record's model. */
  loras: string[];
  models: Option[];
};

/** Only what the form needs: Radiance's models, every guide, recent images and `model`'s LoRAs. */
export function useFormContext(needs: Need[], model: string): FormContext {
  const models = useModels(needs.includes("models")).rows.map(({ id, label, tone }) => ({
    detail: label,
    label: id,
    tone,
    value: id,
  }));
  const guides = useAllEntries("guides", needs.includes("guides")).map((guide) => ({
    label: guide.name || guide.id,
    value: guide.id,
  }));
  const recent = useInfiniteQuery({
    ...queries.media({ kind: "image" }),
    enabled: needs.includes("images"),
  });
  const images = (recent.data?.pages ?? [])
    .flatMap((page) => page.items ?? [])
    .map((item) => ({ id: item.id, title: titleOf(item) }));
  const loras = useLoras(needs.includes("loras") && model ? model : undefined);
  return { guides, images, loras, models };
}

/** Every record of a kind, page after page, for pickers that must offer them all. */
export function useAllEntries(kind: string, enabled: boolean) {
  const list = useInfiniteQuery({ ...libraryQueries.items(kind), enabled });
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = list;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [fetchNextPage, hasNextPage, isFetchingNextPage]);
  return (list.data?.pages ?? []).flatMap((page) => page.items ?? []);
}

export function useEntries(kind: string) {
  const list = useInfiniteQuery(libraryQueries.items(kind));
  return { ...list, items: (list.data?.pages ?? []).flatMap((page) => page.items ?? []) };
}

/** An empty ID is a record not saved yet, so there is nothing to load. */
export const useEntry = (kind: string, id: string) =>
  useQuery({ ...libraryQueries.item(kind, id), enabled: id !== "" });

type Card = { id: string; state?: string };
const STATES: Record<string, [string, Tone]> = {
  closing: ["Unloading", "warn"],
  cold: ["Ready", "ok"],
  failed: ["Failed", "bad"],
  loading: ["Loading", "warn"],
  parked: ["Parked", "bad"],
  resident: ["Loaded", "ok"],
};

/** Radiance's models with their state as a status dot and label. */
export function useModels(enabled = true) {
  const models = useQuery({ ...libraryQueries.models(), enabled });
  const rows = (models.data?.data ?? []).flatMap(({ model, preset }) => {
    const card = model as Card | null;
    if (!card?.id) return [];
    const [label, tone] = STATES[card.state ?? ""] ?? [card.state ?? "Unknown", undefined];
    return [{ id: card.id, label, record: preset, tone }];
  });
  return { ...models, rows };
}

/** Saving sends the version it was loaded at, so a record changed elsewhere is not overwritten. */
export const useSaveEntry = () =>
  useMutation({
    mutationFn: (entry: LibraryEntry) =>
      api.request("PUT /api/plugins/library/items/{kind}/{id...}", {
        body: entry,
        params: { id: entry.id, kind: entry.kind },
      }),
  });

export const useDeleteEntry = () =>
  useMutation({
    mutationFn: (entry: LibraryEntry) =>
      api.request("DELETE /api/plugins/library/items/{kind}/{id...}", {
        params: { id: entry.id, kind: entry.kind },
        query: { version: String(entry.version) },
      }),
  });
