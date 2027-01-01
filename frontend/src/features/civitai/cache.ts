// Civitai's cache keys and reads, apart from the hooks in queries.ts, as its event handlers need only these.
import { api } from "../../api/client.ts";
import type {
  CivitaiCommentPage,
  CivitaiItem,
  CivitaiMediaPage,
  CivitaiModel,
  StudioRoutes,
} from "../../api/types.gen.ts";
import { infiniteQueryOptions, queryOptions } from "../../data/cache/options.ts";
import {
  type Cursor,
  followedPage,
  lanesOf,
  type Listing,
  MEDIA_ORDER,
  MODEL_ORDER,
  nextCursor,
  nextLanes,
} from "./following.ts";

export type CivitaiModelQuery = Omit<
  StudioRoutes["GET /api/plugins/civitai/models"]["query"],
  "cursor" | "page"
>;

export type CivitaiMediaQuery = Omit<
  StudioRoutes["GET /api/plugins/civitai/media"]["query"],
  "cursor" | "page"
>;

const nextPage = (last: Listing, pages: Listing[]) => nextCursor(last, pages.length);

/** Every Civitai query sits under one root; Civitai's answers stay fresh for a few minutes. */
export const civitaiKeys = {
  all: ["plugin", "civitai"],
  bookmarks: ["plugin", "civitai", "bookmarks"],
  /** Whether a check for LoRA updates asked for here is under way. */
  checking: ["plugin", "civitai", "checking"],
  comments: (kind: string, id: number) => ["plugin", "civitai", "comments", kind, id],
  enums: ["plugin", "civitai", "enums"],
  creator: (name: string) => ["plugin", "civitai", "creator", name.toLowerCase()],
  media: (query: CivitaiMediaQuery) => ["plugin", "civitai", "media", query],
  /** Every listing of images and videos. */
  mediaLists: ["plugin", "civitai", "media"],
  metadata: (id: number) => ["plugin", "civitai", "metadata", id],
  model: (id: number) => ["plugin", "civitai", "model", id],
  /** Every model's own page. */
  modelPages: ["plugin", "civitai", "model"],
  models: (query: CivitaiModelQuery) => ["plugin", "civitai", "models", query],
  /** A listing's first page alone, as New File's search shows it. */
  modelsFirst: (query: CivitaiModelQuery) => ["plugin", "civitai", "models", query, "first"],
  places: ["plugin", "civitai", "places"],
  resources: (versions: string[], hashes: string[]) => [
    "plugin",
    "civitai",
    "resources",
    versions,
    hashes,
  ],
  /** Every recipe's models and LoRAs. */
  resourceLists: ["plugin", "civitai", "resources"],
  saved: (kind: "media" | "models", ids: number[]) => ["plugin", "civitai", "saved", kind, ids],
  /** Every saved image and video on hand. */
  savedMedia: ["plugin", "civitai", "saved", "media"],
  // Beside the saved media, so an import marks a post's items too.
  post: (id: number) => ["plugin", "civitai", "saved", "media", "post", id],
  /** What the account posted from Studio. */
  posts: ["plugin", "civitai", "posts"],
  /** What to say of items before they are posted. */
  postCheck: (ids: number[]) => ["plugin", "civitai", "posts", "check", ids],
  runs: ["plugin", "civitai", "runs"],
  sync: ["plugin", "civitai", "sync"],
} as const;

const fresh = 5 * 60_000;

/**
 * A listing keeps its pages, and so its place, for half an hour after it is left. It never refetches
 * by itself, which would ask Civitai for every page again; Refresh does.
 */
const listed = { gcTime: 30 * 60_000 };

/** The most IDs one request takes. */
const IDS = 200;

/** Reads records by ID, a request per batch, in the IDs' order. */
async function byId<T>(ids: number[], read: (ids: string[]) => Promise<T[]>) {
  const all: T[] = [];
  for (let i = 0; i < ids.length; i += IDS)
    all.push(...(await read(ids.slice(i, i + IDS).map(String))));
  return all;
}

export const civitaiQueries = {
  /**
   * Whether a check for LoRA updates asked for here is under way: set as it is asked for, until its
   * event. Read again, as after Studio restarts, it says none is.
   */
  checking: () => queryOptions({ queryFn: () => false, queryKey: civitaiKeys.checking }),
  /** The account's saved models and media, newest first, with its lists. */
  bookmarks: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/civitai/bookmarks"),
      queryKey: civitaiKeys.bookmarks,
    }),
  /** Civitai's base models, for the filters. */
  enums: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/civitai/enums"),
      queryKey: civitaiKeys.enums,
    }),
  /** A creator by name: how they write it, their models' count and their picture. */
  creator: (name: string) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/plugins/civitai/creators/{username}", { params: { username: name } }),
      queryKey: civitaiKeys.creator(name),
      staleTime: 60 * 60_000,
    }),
  /** The images or videos of the creators followed, as one listing in the query's sort. */
  followedMedia: (creators: string[], query: CivitaiMediaQuery) =>
    infiniteQueryOptions({
      getNextPageParam: nextLanes<CivitaiItem>,
      initialPageParam: lanesOf<CivitaiItem>(creators),
      queryFn: ({ pageParam }) =>
        followedPage(
          pageParam,
          (username, cursor) =>
            api.request("GET /api/plugins/civitai/media", {
              query: { ...query, ...cursor, username },
            }),
          MEDIA_ORDER[query.sort ?? ""]!,
        ),
      queryKey: [...civitaiKeys.media(query), "followed", creators],
      ...listed,
    }),
  /** The models of the creators followed, as one listing in the query's sort. */
  followedModels: (creators: string[], query: CivitaiModelQuery) =>
    infiniteQueryOptions({
      getNextPageParam: nextLanes<CivitaiModel>,
      initialPageParam: lanesOf<CivitaiModel>(creators),
      queryFn: ({ pageParam }) =>
        followedPage(
          pageParam,
          (username, cursor) =>
            api.request("GET /api/plugins/civitai/models", {
              query: { ...query, ...cursor, username },
            }),
          MODEL_ORDER[query.sort ?? ""]!,
        ),
      queryKey: [...civitaiKeys.models(query), "followed", creators],
      ...listed,
    }),
  media: (query: CivitaiMediaQuery) =>
    infiniteQueryOptions({
      getNextPageParam: nextPage,
      initialPageParam: {} as Cursor,
      queryFn: ({ pageParam }): Promise<CivitaiMediaPage> =>
        api.request("GET /api/plugins/civitai/media", {
          query: { ...query, ...pageParam },
        }),
      queryKey: civitaiKeys.media(query),
      ...listed,
    }),
  /** A model's, image's or video's comments, a page at a time. */
  comments: (kind: "model" | "media", id: number) =>
    infiniteQueryOptions({
      getNextPageParam: (last: CivitaiCommentPage) => last.cursor || undefined,
      initialPageParam: "",
      queryFn: ({ pageParam }): Promise<CivitaiCommentPage> =>
        api.request("GET /api/plugins/civitai/comments", {
          query: { kind, id: String(id), ...(pageParam && { cursor: pageParam }) },
        }),
      queryKey: civitaiKeys.comments(kind, id),
      staleTime: fresh,
    }),
  /** How an image or video was made, as its post, its own file and Civitai's names together say. */
  metadata: (id: number) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/plugins/civitai/media/{id}/metadata", {
          params: { id: String(id) },
        }),
      queryKey: civitaiKeys.metadata(id),
    }),
  model: (id: number) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/plugins/civitai/models/{id}", { params: { id: String(id) } }),
      queryKey: civitaiKeys.model(id),
      staleTime: fresh,
    }),
  models: (query: CivitaiModelQuery) =>
    infiniteQueryOptions({
      getNextPageParam: nextPage,
      initialPageParam: {} as Cursor,
      queryFn: ({ pageParam }) =>
        api.request("GET /api/plugins/civitai/models", {
          query: { ...query, ...pageParam },
        }),
      queryKey: civitaiKeys.models(query),
      ...listed,
    }),
  /** The creators the account follows and the models and searches it saved, A–Z. */
  places: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/civitai/places"),
      queryKey: civitaiKeys.places,
    }),
  /** The models an image or video was made with, named by version ID or file hash. */
  resources: (versions: string[], hashes: string[]) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/plugins/civitai/resources", {
          query: { hash: hashes, version: versions },
        }),
      queryKey: civitaiKeys.resources(versions, hashes),
      staleTime: fresh,
    }),
  /** Images and videos by ID, such as the saved ones or a model's samples. */
  savedMedia: (ids: number[]) =>
    queryOptions({
      queryFn: () =>
        byId(ids, async (batch) => {
          const page = await api.request("GET /api/plugins/civitai/media", {
            query: { ids: batch },
          });
          return page.items ?? [];
        }),
      queryKey: civitaiKeys.saved("media", ids),
      staleTime: fresh,
    }),
  /** A post's images and videos, which Import All brings in as one run. */
  post: (id: number) =>
    queryOptions({
      queryFn: async () => {
        const page = await api.request("GET /api/plugins/civitai/media", {
          query: { postId: String(id), limit: "100" },
        });
        return page.items ?? [];
      },
      queryKey: civitaiKeys.post(id),
      staleTime: fresh,
    }),
  /** Models by ID, such as the saved ones, or of those only the kinds and base models `only` asks for. */
  savedModels: (
    ids: number[],
    only: Pick<CivitaiModelQuery, "baseModel" | "kind" | "rating"> = {},
  ) =>
    queryOptions({
      queryFn: () =>
        byId(ids, async (batch) => {
          const page = await api.request("GET /api/plugins/civitai/models", {
            query: { ...only, ids: batch },
          });
          return page.items ?? [];
        }),
      queryKey: [...civitaiKeys.saved("models", ids), only],
      staleTime: fresh,
    }),
  /** What the account posted from Studio, newest first. */
  posts: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/civitai/posts"),
      queryKey: civitaiKeys.posts,
    }),
  /** What to say of items before they are posted, or why they can't be. */
  postCheck: (ids: number[]) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/plugins/civitai/posts/check", { query: { id: ids.map(String) } }),
      queryKey: civitaiKeys.postCheck(ids),
      staleTime: 0,
    }),
  /** The runs waiting for the LoRAs they need to install. */
  runs: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/civitai/runs"),
      queryKey: civitaiKeys.runs,
    }),
  /** The Civitai account the account's lists sync with. */
  sync: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/civitai/sync"),
      queryKey: civitaiKeys.sync,
    }),
};
