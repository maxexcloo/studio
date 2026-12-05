// Civitai through Studio's plugin: models and media with Civitai's own filters, a model's versions,
// bookmarks, and an image's prompt, from its metadata or described by a vision model. Studio caps
// the rating levels at what the account may see.
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, queries, useStudioEvent } from "studio-web";
import type { CivitaiItem, CivitaiModel, JSONValue, StudioRoutes } from "studio-web/types";

export type { CivitaiItem, CivitaiModel };
export type CivitaiShow = "media" | "models" | "saved";
export type CivitaiFilters = {
  /** One base model, such as "Flux.1 D"; empty for any. */
  base: string;
  /** Models: model, lora, locon or vae. Media: image or video. Empty for any. */
  kind: string;
  period: string;
  q: string;
  /** Civitai's rating levels as a bit mask (PG 1, PG-13 2, R 4, X 8, XXX 16); 0 for the account's. */
  rating: number;
  show: CivitaiShow;
  sort: string;
  /** Media of one model version, opened from the model. */
  version?: string;
};

export const initialCivitai: CivitaiFilters = {
  base: "",
  kind: "",
  period: "AllTime",
  q: "",
  rating: 0,
  show: "models",
  sort: "Highest Rated",
};

const keys = {
  bookmarks: ["plugin", "civitai", "bookmarks"],
  enums: ["plugin", "civitai", "enums"],
  item: (id: string) => ["plugin", "civitai", "media", id],
  list: (filters: CivitaiFilters) => ["plugin", "civitai", "list", filters],
  model: (id: string) => ["plugin", "civitai", "model", id],
} as const;

type Cursor = { cursor?: string; page?: string };
type Listing = { hasNext: boolean; nextCursor: string };

/** Civitai pages by cursor when it gives one, else by page number. */
const nextPage = (last: Listing, pages: Listing[]): Cursor | undefined =>
  !last.hasNext
    ? undefined
    : last.nextCursor
      ? { cursor: last.nextCursor }
      : { page: String(pages.length + 1) };

function listQuery(filters: CivitaiFilters, page: Cursor) {
  const query: StudioRoutes["GET /api/plugins/civitai/media"]["query"] = {
    ...page,
    period: filters.period,
    sort: filters.sort,
  };
  if (filters.base) query.baseModel = filters.base;
  if (filters.kind) query.kind = filters.kind;
  if (filters.q.trim()) query.q = filters.q.trim();
  if (filters.rating) query.rating = String(filters.rating);
  if (filters.version) query.versionId = filters.version;
  return query;
}

export function useCivitaiModels(filters: CivitaiFilters, enabled: boolean) {
  const list = useInfiniteQuery({
    enabled,
    getNextPageParam: nextPage,
    initialPageParam: {} as Cursor,
    queryFn: ({ pageParam, signal }) =>
      api.request("GET /api/plugins/civitai/models", {
        query: listQuery(filters, pageParam),
        signal,
      }),
    queryKey: keys.list(filters),
  });
  return { ...list, items: (list.data?.pages ?? []).flatMap((page) => page.items ?? []) };
}

export function useCivitaiMedia(filters: CivitaiFilters, enabled: boolean) {
  const list = useInfiniteQuery({
    enabled,
    getNextPageParam: nextPage,
    initialPageParam: {} as Cursor,
    queryFn: ({ pageParam, signal }) =>
      api.request("GET /api/plugins/civitai/media", {
        query: listQuery(filters, pageParam),
        signal,
      }),
    queryKey: keys.list(filters),
  });
  return { ...list, items: (list.data?.pages ?? []).flatMap((page) => page.items ?? []) };
}

export const useBaseModels = () =>
  useQuery({
    queryFn: ({ signal }) => api.request("GET /api/plugins/civitai/enums", { signal }),
    queryKey: keys.enums,
    staleTime: Infinity,
  }).data?.baseModels ?? [];

export const useCivitaiModel = (id: string) =>
  useQuery({
    queryFn: ({ signal }) =>
      api.request("GET /api/plugins/civitai/models/{id}", { params: { id }, signal }),
    queryKey: keys.model(id),
  });

export const useCivitaiItem = (id: string) =>
  useQuery({
    queryFn: ({ signal }) =>
      api.request("GET /api/plugins/civitai/media/{id}", { params: { id }, signal }),
    queryKey: keys.item(id),
  });

/** Saved models and media; the bookmark event keeps every device's list current. */
export function useCivitaiBookmarks() {
  const client = useQueryClient();
  const list = useQuery({
    queryFn: ({ signal }) => api.request("GET /api/plugins/civitai/bookmarks", { signal }),
    queryKey: keys.bookmarks,
  });
  const refresh = () => void client.invalidateQueries({ queryKey: keys.bookmarks });
  useStudioEvent("civitai.bookmark.changed", refresh);
  const toggle = useMutation({
    mutationFn: ({ id, kind, saved }: { id: number; kind: "media" | "model"; saved: boolean }) => {
      const params = { id: String(id), kind };
      return saved
        ? api.request("DELETE /api/plugins/civitai/bookmarks/{kind}/{id}", { params })
        : api.request("PUT /api/plugins/civitai/bookmarks/{kind}/{id}", { params });
    },
    onSettled: refresh,
  });
  const items = list.data?.items ?? [];
  const saved = (kind: "media" | "model", id: number) =>
    items.some((each) => each.kind === kind && each.id === id);
  return { items, saved, toggle };
}

/** The saved models themselves, newest first. */
export function useSavedModels(enabled: boolean) {
  const { items } = useCivitaiBookmarks();
  const ids = items.filter((each) => each.kind === "model").map((each) => String(each.id));
  const client = useQueryClient();
  const models = useQuery({
    enabled: enabled && ids.length > 0,
    queryFn: () =>
      Promise.all(
        ids.map((id) =>
          client.fetchQuery({
            queryFn: ({ signal }) =>
              api.request("GET /api/plugins/civitai/models/{id}", { params: { id }, signal }),
            queryKey: keys.model(id),
          }),
        ),
      ),
    queryKey: [...keys.bookmarks, "models", ids],
  });
  return { ...models, items: ids.length ? (models.data ?? []) : [] };
}

/** Administrators copy a model or one version into Library, or tie it to a Radiance model. */
export function useCivitaiAdmin(id: number) {
  const client = useQueryClient();
  const settle = () => void client.invalidateQueries({ queryKey: keys.model(String(id)) });
  const importModel = useMutation({
    mutationFn: () =>
      api.request("POST /api/plugins/civitai/models/{id}/import", { params: { id: String(id) } }),
    onSettled: settle,
  });
  const importVersion = useMutation({
    mutationFn: (version: number) =>
      api.request("POST /api/plugins/civitai/model-versions/{id}/import", {
        params: { id: String(version) },
      }),
    onSettled: settle,
  });
  const link = useMutation({
    mutationFn: (model: string) =>
      api.request("POST /api/plugins/civitai/models/{id}/link", {
        body: { model },
        params: { id: String(id) },
      }),
    onSettled: settle,
  });
  return { importModel, importVersion, link };
}

/** Radiance's models, which a Civitai model can be linked to. */
export const useRadianceModels = (enabled: boolean) =>
  (useQuery({ ...queries.models(), enabled }).data?.data ?? []).map((model) => model.id);

/** A vision model's prompt for a Civitai image, with the image's own negative prompt. */
export const describeCivitai = (id: number) =>
  api.request("POST /api/plugins/civitai/media/{id}/describe", { params: { id: String(id) } });

type Meta = Record<string, JSONValue>;

const object = (value: JSONValue | undefined): Meta =>
  value && typeof value === "object" && !Array.isArray(value) ? value : {};

/**
 * The generation settings Civitai lists for an image, by their Civitai names. Looked up alone,
 * Civitai nests them one level deeper.
 */
export function metaOf(item: CivitaiItem): Meta {
  const meta = object(item.meta);
  return typeof meta.meta === "object" ? object(meta.meta) : meta;
}

export const text = (value: JSONValue | undefined) =>
  typeof value === "string" || typeof value === "number" ? String(value) : "";

/**
 * A smaller rendition for tiles: Civitai's image host takes its size in the path, and a still
 * frame of a video.
 */
export function civitaiThumb(url: string, width = 450) {
  const size = `anim=false,width=${width}`;
  if (!url.startsWith("https://image.civitai.com/")) return url;
  const parts = url.split("/");
  const at = parts.findIndex((part) => /^(width|original|anim)=/.test(part));
  if (at >= 0) parts[at] = size;
  else parts.splice(parts.length - 1, 0, size);
  return parts.join("/");
}

/** A model's cover: its newest version's first image. */
export const coverOf = (model: CivitaiModel) => model.modelVersions?.[0]?.images?.[0];

const TYPES: Record<string, string> = { LORA: "LoRA", TextualInversion: "Embedding" };

/** Civitai's model type as Studio names it: LORA as LoRA, TextualInversion as Embedding. */
export const typeLabel = (type: string) => TYPES[type] ?? type;
