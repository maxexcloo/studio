// Keeps every cached gallery list in step with one media item, mirroring the server's filter
// and order (internal/store/gallery.go). Filters the client cannot evaluate refetch instead.
import type { QueryClient } from "@tanstack/query-core";

import type { StoreMedia } from "../api/types.gen.ts";
import { contains, find, insert, patch, remove, replace, type Pages } from "./lists.ts";
import { keys, type MediaFilter } from "./queries.ts";

const UPLOADS = ["upload", "share"];
const truthy = (value: string) => ["1", "t", "T", "true", "TRUE", "True"].includes(value);

function instant(value: string | undefined) {
  if (value === undefined || value === "") return null;
  return /^\d+$/.test(value) ? Number(value) : undefined;
}

/** Filters and orders only the server can evaluate, such as tags, Similar or a random order. */
const SERVER_ONLY = [
  "aspect",
  "collection",
  "comparison",
  "favourite",
  "lora",
  "origin",
  "originals",
  "review",
  "similar",
  "size",
  "tag",
  "viewed",
] as const;

const chronological = (filter: MediaFilter) =>
  !filter.sort || filter.sort === "newest" || filter.sort === "oldest";

/** Whether the item belongs in a list with this filter, or undefined when only the server knows. */
export function matches(filter: MediaFilter, item: StoreMedia): boolean | undefined {
  const from = instant(filter.from);
  const until = instant(filter.until);
  const models = [filter.model ?? []].flat();
  const video = filter["has-video"] ? truthy(filter["has-video"]) : null;
  const checks = [
    !item.hidden,
    // Uploads list only when asked for, or in a set, a collection or Trash (the server's rule).
    Boolean(filter.origin || filter.set || filter.collection || truthy(filter.trash ?? "")) ||
      !UPLOADS.includes(item.origin),
    (item.deletedAt !== undefined) === truthy(filter.trash ?? ""),
    !filter.kind || item.kind === filter.kind,
    !filter.verdict || item.verdict === filter.verdict,
    !truthy(filter["exclude-disliked"] ?? "") || item.verdict !== "dislike",
    !filter.set || item.setId === filter.set,
    models.length === 0 || models.includes(item.model),
    !from || item.createdAt >= from,
    !until || item.createdAt < until,
    // Whether an image's set holds a video is known only to the server.
    video === null || (item.kind === "video" ? video : item.setId !== "" || !video),
  ];
  if (checks.includes(false)) return false;
  // A list of chosen items keeps their order, which only the server applies.
  if (filter.id !== undefined)
    return [filter.id].flat().includes(String(item.id)) ? undefined : false;
  const unknown =
    filter.q?.trim() ||
    from === undefined ||
    until === undefined ||
    SERVER_ONLY.some((key) => filter[key] !== undefined && filter[key] !== "") ||
    !chronological(filter);
  return unknown || (video !== null && item.kind !== "video" && item.setId !== "")
    ? undefined
    : true;
}

/** Whether a sorts before b in a list with this filter. */
export function before(filter: MediaFilter) {
  const direction = filter.sort === "oldest" ? -1 : 1;
  return (a: StoreMedia, b: StoreMedia) =>
    direction * (a.createdAt - b.createdAt || a.id - b.id) > 0;
}

function lists(client: QueryClient) {
  return client.getQueryCache().findAll({ queryKey: keys.mediaLists });
}

/** Whether an item took `id` as a reference without being made from it (`Store.Derived`). */
function derivedFrom(item: StoreMedia, id: number) {
  const { referenceIds } = (item.params ?? {}) as { referenceIds?: number[] };
  return item.parentId !== id && Boolean(referenceIds?.includes(id));
}

/** Records a new state of an item: its own query, every list and any versions or derived results that hold it. */
export function upsertMedia(client: QueryClient, item: StoreMedia) {
  // Seeding the item's own query lets a feed show new results without fetching each one.
  if (client.getQueryState(keys.item(item.id)))
    patch<StoreMedia>(client, keys.item(item.id), () => item);
  else client.setQueryData(keys.item(item.id), item);
  for (const query of lists(client)) {
    const filter = query.queryKey[1] as MediaFilter;
    const data = query.state.data as Pages<StoreMedia> | undefined;
    const present = contains(data, item.id);
    const fits = matches(filter, item);
    if (fits === undefined) {
      if (present)
        patch(client, query.queryKey, (pages: Pages<StoreMedia>) => replace(pages, item));
      void client.invalidateQueries({ exact: true, queryKey: query.queryKey });
    } else if (fits) {
      patch(client, query.queryKey, (pages: Pages<StoreMedia>) =>
        present ? replace(pages, item) : insert(pages, item, before(filter)),
      );
    } else if (present) {
      patch(client, query.queryKey, (pages: Pages<StoreMedia>) => remove(pages, item.id));
    }
  }
  for (const query of client.getQueryCache().findAll({ queryKey: keys.items })) {
    const [, id, part] = query.queryKey as [string, number, string?];
    if (part !== "versions" && part !== "derived") continue;
    const family = (query.state.data as StoreMedia[] | null | undefined) ?? [];
    const member = family.some((version) => version.id === item.id);
    const joins =
      part === "derived"
        ? derivedFrom(item, id)
        : item.parentId !== undefined && family.some((version) => version.id === item.parentId);
    const listed = item.deletedAt === undefined && !item.hidden;
    if (member && listed)
      patch(client, query.queryKey, (data: StoreMedia[]) =>
        data.map((v) => (v.id === item.id ? item : v)),
      );
    else if (member)
      patch(client, query.queryKey, (data: StoreMedia[]) => data.filter((v) => v.id !== item.id));
    else if (joins) void client.invalidateQueries({ exact: true, queryKey: query.queryKey });
  }
}

/** Removes a purged item everywhere. */
export function purgeMedia(client: QueryClient, id: number) {
  client.removeQueries({ queryKey: keys.item(id) });
  for (const query of lists(client)) {
    if (contains(query.state.data as Pages<StoreMedia> | undefined, id)) {
      patch(client, query.queryKey, (pages: Pages<StoreMedia>) => remove(pages, id));
    }
  }
  for (const query of client.getQueryCache().findAll({ queryKey: keys.items })) {
    const family =
      query.queryKey[2] === "versions" || query.queryKey[2] === "derived"
        ? (query.state.data as StoreMedia[] | null | undefined)
        : null;
    if (family?.some((version) => version.id === id)) {
      patch(client, query.queryKey, (data: StoreMedia[]) =>
        data.filter((version) => version.id !== id),
      );
    }
  }
}

/** The cached state of an item from its own query or any list. */
export function cachedMedia(client: QueryClient, id: number) {
  const own = client.getQueryData<StoreMedia>(keys.item(id));
  if (own) return own;
  for (const query of lists(client)) {
    const item = find(query.state.data as Pages<StoreMedia> | undefined, id);
    if (item) return item;
  }
  return undefined;
}
