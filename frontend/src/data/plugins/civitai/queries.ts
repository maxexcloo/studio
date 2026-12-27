import { api } from "../../../api/client.ts";
import type {
  CivitaiBookmark,
  CivitaiBookmarkEditInput,
  CivitaiBookmarkList,
  CivitaiItem,
  CivitaiCommentPage,
  CivitaiMediaPage,
  CivitaiMediaStats,
  CivitaiModel,
  CivitaiModelVersion,
  CivitaiSavedPage,
  StudioRoutes,
} from "../../../api/types.gen.ts";
import { infiniteQueryOptions, queryOptions } from "../../cache/options.ts";

export type {
  CivitaiBookmark,
  CivitaiBookmarkEditInput,
  CivitaiBookmarkList,
  CivitaiItem,
  CivitaiMediaStats,
  CivitaiModel,
  CivitaiModelVersion,
  CivitaiSavedPage,
};
export type CivitaiModelQuery = Omit<
  StudioRoutes["GET /api/plugins/civitai/models"]["query"],
  "cursor" | "page"
>;
export type CivitaiMediaQuery = Omit<
  StudioRoutes["GET /api/plugins/civitai/media"]["query"],
  "cursor" | "page"
>;

type Listing = { hasNext: boolean; nextCursor: string };
type Cursor = { cursor?: string; page?: string };

/** Civitai pages by cursor where it gives one, else by page number. */
const nextPage = (last: Listing, pages: Listing[]): Cursor | undefined =>
  !last.hasNext
    ? undefined
    : last.nextCursor
      ? { cursor: last.nextCursor }
      : { page: String(pages.length + 1) };

/** Every Civitai query sits under one root; Civitai's answers stay fresh for a few minutes. */
export const civitaiKeys = {
  all: ["plugin", "civitai"],
  bookmarks: ["plugin", "civitai", "bookmarks"],
  comments: (kind: string, id: number) => ["plugin", "civitai", "comments", kind, id],
  enums: ["plugin", "civitai", "enums"],
  follows: ["plugin", "civitai", "follows"],
  creator: (name: string) => ["plugin", "civitai", "creator", name.toLowerCase()],
  media: (query: CivitaiMediaQuery) => ["plugin", "civitai", "media", query],
  metadata: (id: number) => ["plugin", "civitai", "metadata", id],
  model: (id: number) => ["plugin", "civitai", "model", id],
  models: (query: CivitaiModelQuery) => ["plugin", "civitai", "models", query],
  pages: ["plugin", "civitai", "pages"],
  resources: (versions: string[], hashes: string[]) => [
    "plugin",
    "civitai",
    "resources",
    versions,
    hashes,
  ],
  saved: (kind: "media" | "models", ids: number[]) => ["plugin", "civitai", "saved", kind, ids],
  // Beside the saved media, so an import marks a post's items too.
  post: (id: number) => ["plugin", "civitai", "saved", "media", "post", id],
  runs: ["plugin", "civitai", "runs"],
  sync: ["plugin", "civitai", "sync"],
} as const;

const fresh = 5 * 60_000;

/**
 * A listing keeps its pages, and so its place, for half an hour after it is left. It never refetches
 * by itself, which would ask Civitai for every page again; Refresh does.
 */
const listed = { gcTime: 30 * 60_000, staleTime: Infinity };

/** The most IDs one request takes. */
const IDS = 200;
/** Reads records by ID, a request per batch, in the IDs' order. */
async function byId<T>(ids: number[], read: (ids: string[]) => Promise<T[]>) {
  const all: T[] = [];
  for (let i = 0; i < ids.length; i += IDS)
    all.push(...(await read(ids.slice(i, i + IDS).map(String))));
  return all;
}

/**
 * The newest from each creator, joined as one page: Civitai lists one creator at a time. Four are
 * asked at once, so a long list of creators stays within Civitai's rate limit.
 */
async function fromEach<P extends { items: unknown[] | null }>(
  creators: string[],
  read: (username: string) => Promise<P>,
): Promise<P> {
  const pages: P[] = [];
  for (let i = 0; i < creators.length; i += 4)
    pages.push(...(await Promise.all(creators.slice(i, i + 4).map(read))));
  return {
    ...pages[0],
    items: pages.flatMap((p) => p.items ?? []),
    hasNext: false,
    nextCursor: "",
  };
}
const NEWEST = "Newest";
const ONE_PAGE = { getNextPageParam: () => undefined, initialPageParam: {} as Cursor };

export const civitaiQueries = {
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
      staleTime: Infinity,
    }),
  /** A creator by name: how they write it, their models' count and their picture. */
  creator: (name: string) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/plugins/civitai/creators/{username}", { params: { username: name } }),
      queryKey: civitaiKeys.creator(name),
      staleTime: 60 * 60_000,
    }),
  /** The creators the account follows, A–Z. */
  follows: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/civitai/follows"),
      queryKey: civitaiKeys.follows,
    }),
  /** The newest images or videos of the creators followed, newest first. */
  followedMedia: (creators: string[], query: CivitaiMediaQuery) =>
    infiniteQueryOptions({
      ...ONE_PAGE,
      queryFn: async (): Promise<CivitaiMediaPage> => {
        const page = await fromEach(creators, (username) =>
          api.request("GET /api/plugins/civitai/media", {
            query: { ...query, username, sort: NEWEST },
          }),
        );
        const made = (i: CivitaiItem) => i.createdAt ?? "";
        return {
          ...page,
          items: (page.items ?? []).toSorted((a, b) => made(b).localeCompare(made(a))),
        };
      },
      queryKey: [...civitaiKeys.media(query), "followed", creators],
      ...listed,
    }),
  /** The newest models of the creators followed, by their latest version, newest first. */
  followedModels: (creators: string[], query: CivitaiModelQuery) =>
    infiniteQueryOptions({
      ...ONE_PAGE,
      queryFn: async () => {
        const page = await fromEach(creators, (username) =>
          api.request("GET /api/plugins/civitai/models", {
            query: { ...query, username, sort: NEWEST },
          }),
        );
        const made = (m: CivitaiModel) => m.modelVersions?.[0]?.publishedAt ?? "";
        return {
          ...page,
          items: (page.items ?? []).toSorted((a, b) => made(b).localeCompare(made(a))),
        };
      },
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
  /** The generation metadata an image's file carries, else what Civitai lists for it. */
  metadata: (id: number) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/plugins/civitai/media/{id}/metadata", {
          params: { id: String(id) },
        }),
      queryKey: civitaiKeys.metadata(id),
      staleTime: Infinity,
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
  /** The account's saved creators and searches. */
  pages: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/civitai/pages"),
      queryKey: civitaiKeys.pages,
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
