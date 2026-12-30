// Keeps every cached gallery list in step with one media item, mirroring the server's filter
// and order (internal/store/listing/gallery.go). Filters the client cannot evaluate refetch instead, once
// per burst of changes.
import type { QueryClient } from "@tanstack/query-core";

import { IMPORTED_ORIGINS, UPLOADED_ORIGINS, type StoreMedia } from "../../api/types.gen.ts";
import {
  contains,
  find,
  insert,
  invalidate,
  patch,
  queriesUnder,
  refreshSoon,
  remove,
  replace,
  type Pages,
} from "../cache/lists.ts";
import { keys, type MediaFilter } from "../cache/queries.ts";
import { equal } from "../cache/share.ts";

/** What the Imported view lists (the server's rule): every item brought in from outside Studio. */
const imported = (item: StoreMedia) =>
  (IMPORTED_ORIGINS as readonly string[]).includes(item.origin);
/** What the Uploads view lists (the server's rule): uploads, shares and URL imports. */
const uploaded = (item: StoreMedia) =>
  (UPLOADED_ORIGINS as readonly string[]).includes(item.origin);
const truthy = (value: string) => ["1", "t", "T", "true", "TRUE", "True"].includes(value);

function instant(value: string | undefined) {
  if (value === undefined || value === "") return null;
  return /^\d+$/.test(value) ? Number(value) : undefined;
}

/** Filters and orders only the server can evaluate, such as tags or a random order. */
const SERVER_ONLY = [
  "aspect",
  "character",
  "chats",
  "collection",
  "comparison",
  "comparisons",
  "family",
  "folded",
  "ids",
  "lora",
  "max-duration",
  "min-duration",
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

/** Rereads the lists and filter counts of what Dream's deck discarded, as only the server knows which are. */
export function refreshDiscards(client: QueryClient) {
  for (const key of [keys.mediaLists, keys.facetLists])
    for (const { queryKey } of queriesUnder(client, key))
      if ((queryKey[1] as MediaFilter | undefined)?.discards) refreshSoon(client, queryKey, true);
}

/** Whether the item belongs in a list with this filter, or undefined when only the server knows. */
function matches(filter: MediaFilter, item: StoreMedia): boolean | undefined {
  if (filter.discards) return item.hidden ? undefined : false;
  const from = instant(filter.from);
  const until = instant(filter.until);
  const models = [filter.model ?? []].flat();
  const video = filter["has-video"] ? truthy(filter["has-video"]) : null;
  // Items asked for by ID list whatever the gallery leaves out, as the server lists them.
  const chosen = filter.id !== undefined;
  const checks = [
    // An upscaled copy lists as an item where the list asks for them.
    chosen || !item.hidden || (truthy(filter.upscales ?? "") && item.action === "upscale"),
    // Imported items list only when asked for, or in a set, a collection or a comparison (the server's rule).
    filter.uploads
      ? uploaded(item)
      : filter.imported
        ? imported(item)
        : chosen ||
          Boolean(
            filter.origin ||
            filter.set ||
            filter.collection ||
            filter.comparisons ||
            filter["comparison-id"],
          ) ||
          !imported(item),
    !filter.kind || item.kind === filter.kind,
    // Disliked items list only under the Hidden filter, or any verdict, or chosen.
    filter.verdict === "any" ||
      (filter.verdict ? item.verdict === filter.verdict : chosen || item.verdict !== "hide"),
    // Archived items list only in the Archived view.
    filter.review === "any" ||
      (filter.review ? item.review === filter.review : chosen || item.review !== "archived"),
    !filter.set || String(item.setId) === filter.set,
    !filter["comparison-id"] || String(item.comparisonId) === filter["comparison-id"],
    !filter["origin-ref"] || item.originRef === filter["origin-ref"],
    !filter["origin-ref-prefix"] || !!item.originRef?.startsWith(filter["origin-ref-prefix"]),
    models.length === 0 || models.includes(item.model),
    !from || item.createdAt >= from,
    !until || item.createdAt < until,
    // Whether an image's set holds a video is known only to the server.
    video === null || (item.kind === "video" ? video : item.setId !== undefined || !video),
  ];
  if (checks.includes(false)) return false;
  // A list of chosen items keeps their order, which only the server applies.
  if (chosen) return [filter.id].flat().includes(String(item.id)) ? undefined : false;
  const unknown =
    filter.q?.trim() ||
    from === undefined ||
    until === undefined ||
    SERVER_ONLY.some((key) => {
      const value = filter[key];
      return Array.isArray(value) ? value.length > 0 : !["", "any", undefined].includes(value);
    }) ||
    !chronological(filter);
  return unknown || (video !== null && item.kind !== "video" && item.setId !== undefined)
    ? undefined
    : true;
}

/** Whether a sorts before b in a list with this filter. */
function before(filter: MediaFilter) {
  const direction = filter.sort === "oldest" ? -1 : 1;
  return (a: StoreMedia, b: StoreMedia) =>
    direction * (a.createdAt - b.createdAt || a.id - b.id) > 0;
}

/** What a server-only filter or order can read of an item. */
const SERVER_READ = [
  "tags",
  "review",
  "viewedAt",
  "prompt",
  "title",
  "notes",
  "caption",
  "parentId",
  "setId",
] as const;
/**
 * Whether a server-only filter or order reads an item as it did, so a listed item changed in nothing
 * it reads (a Like, say) keeps its place without refetching the list.
 */
const readsSame = (filter: MediaFilter, was: StoreMedia, now: StoreMedia) =>
  SERVER_READ.every((field) => equal(was[field], now[field])) &&
  (filter.sort !== "starred" || was.verdict === now.verdict);

const lists = (client: QueryClient) => queriesUnder(client, keys.mediaLists);

/** Whether an item took `id` as a reference without being made from it (`Store.Derived`). */
function derivedFrom(item: StoreMedia, id: number) {
  return item.parentId !== id && Boolean(item.settings.references?.some((r) => r.id === id));
}

/** Records a new state of an item: its own query, every list and any versions or derived results that hold it. */
export function upsertMedia(client: QueryClient, item: StoreMedia) {
  // Seeding the item's own query lets a feed show new results without fetching each one.
  upsertOwnMedia(client, item);
  for (const query of lists(client)) {
    const filter = query.queryKey[1] as MediaFilter;
    const data = query.state.data as Pages<StoreMedia> | undefined;
    const present = contains(data, item.id);
    const fits = matches(filter, item);
    if (fits === undefined) {
      if (present)
        patch(client, query.queryKey, (pages: Pages<StoreMedia>) => replace(pages, item));
      const was = present && find(data, item.id);
      if (!was || !readsSame(filter, was, item)) refreshSoon(client, query.queryKey, true);
    } else if (fits) {
      patch(client, query.queryKey, (pages: Pages<StoreMedia>) =>
        contains(pages, item.id) ? replace(pages, item) : insert(pages, item, before(filter)),
      );
    } else if (present) {
      patch(client, query.queryKey, (pages: Pages<StoreMedia>) => remove(pages, item.id));
    }
  }
  // A new upscaled copy joins its image's list.
  if (item.action === "upscale" && item.parentId !== undefined)
    invalidate(client, { exact: true, queryKey: keys.upscales(item.parentId) });
  for (const query of queriesUnder(client, keys.items)) {
    const [, id, part] = query.queryKey as [string, number, string?];
    if (part !== "versions" && part !== "derived") continue;
    const family = (query.state.data as StoreMedia[] | null | undefined) ?? [];
    const member = family.some((version) => version.id === item.id);
    const joins =
      part === "derived"
        ? derivedFrom(item, id)
        : item.parentId !== undefined && family.some((version) => version.id === item.parentId);
    if (member && !item.hidden)
      patch(client, query.queryKey, (data: StoreMedia[]) =>
        data.map((v) => (v.id === item.id ? item : v)),
      );
    else if (member)
      patch(client, query.queryKey, (data: StoreMedia[]) => data.filter((v) => v.id !== item.id));
    else if (joins) invalidate(client, { exact: true, queryKey: query.queryKey });
  }
}

/** Records a new state of an item in its own query alone. */
export function upsertOwnMedia(client: QueryClient, item: StoreMedia) {
  if (client.getQueryState(keys.item(item.id)))
    patch<StoreMedia>(client, keys.item(item.id), () => item);
  else client.setQueryData(keys.item(item.id), item);
}

/** Removes a deleted item everywhere. */
export function purgeMedia(client: QueryClient, id: number) {
  client.removeQueries({ queryKey: keys.item(id) });
  for (const query of lists(client)) {
    if (contains(query.state.data as Pages<StoreMedia> | undefined, id)) {
      patch(client, query.queryKey, (pages: Pages<StoreMedia>) => remove(pages, id));
    }
  }
  for (const query of queriesUnder(client, keys.items)) {
    const family = ["versions", "derived", "upscales"].includes(query.queryKey[2] as string)
      ? (query.state.data as { id: number }[] | null | undefined)
      : null;
    if (family?.some((version) => version.id === id)) {
      patch(client, query.queryKey, (data: { id: number }[]) =>
        data.filter((version) => version.id !== id),
      );
    }
  }
}

/** An item's versions from any cached family that holds it: every member's versions are the same list. */
export function cachedVersions(client: QueryClient, id: number) {
  for (const query of queriesUnder(client, keys.items)) {
    const family = query.queryKey[2] === "versions" && (query.state.data as StoreMedia[] | null);
    if (family && family.some((version) => version.id === id)) return family;
  }
  return undefined;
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
