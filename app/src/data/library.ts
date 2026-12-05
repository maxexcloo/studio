// Library records by kind, the models Radiance serves, and saving or deleting a record.
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { api, queries, useMediaList } from "studio-web";
import { type LibraryEntry, libraryQueries } from "studio-web/library";

import type { FormContext } from "@/components/library";
import { useLoras } from "@/data/compose";
import { titleOf } from "@/data/media";
import type { IconName, Tone } from "@/ui/types";

export type { LibraryEntry };

/** The kinds the Library plugin serves, in legacy's order, with who may see each. */
export const KINDS: { icon: IconName; kind: string; show?: "admin" | string; title: string }[] = [
  { icon: "image", kind: "presets", title: "Presets" },
  { icon: "bookmark", kind: "shared-presets", title: "Shared Presets" },
  { icon: "ai", kind: "styles", title: "Styles" },
  { icon: "details", kind: "guides", title: "Guides" },
  { icon: "compare", kind: "guide-bindings", show: "admin", title: "Guide Bindings" },
  { icon: "lora", kind: "loras", show: "loras", title: "LoRAs" },
  { icon: "person", kind: "people", show: "characters", title: "People" },
  { icon: "options", kind: "templates", title: "Templates" },
  { icon: "chat", kind: "instructions", show: "admin", title: "Instructions" },
  { icon: "settings", kind: "profiles", show: "admin", title: "Studio Models" },
];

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

/** Radiance's models, Library guides, recent gallery images and the LoRAs for `model`. */
export function useFormContext(model: string): FormContext {
  const { admin } = useKinds();
  const models = useModels().rows.map(({ id, label, tone }) => ({
    detail: label,
    label: id,
    tone,
    value: id,
  }));
  const guides = useEntries("guides").items.map((guide) => ({
    label: guide.name || guide.id,
    value: guide.id,
  }));
  const images = useMediaList({ kind: "image" }).items.map((item) => ({
    id: item.id,
    title: titleOf(item),
  }));
  return { admin, guides, images, loras: useLoras(model || undefined), models };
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
export function useModels() {
  const models = useQuery(libraryQueries.models());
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
