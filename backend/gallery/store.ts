import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { setImmediate as yieldTurn } from "node:timers/promises";

import type { MediaItem } from "../../shared/media.ts";
import type { QueueMedia } from "../../shared/queue.ts";
import { placeholderTitle, replyTitle } from "../../shared/titles.ts";
import { recordBelongsToAccount } from "../account/account-ownership.ts";
import { localOutputFile } from "../comfy/comfy.ts";
import type { DreamItem } from "../domain/dream.ts";
import { generationRecord } from "../domain/generation-record.ts";
import { createResultNumbers } from "../domain/result-numbers.ts";
import { dataDir } from "../persistence/data-dir.ts";
import {
  chatConversation,
  chatTurn,
  galleryKey,
  listedChatSet,
  galleryOrder as order,
  summaryFields,
} from "../persistence/gallery-rows.ts";
import {
  mediaFile,
  mediaParams,
  mediaPath,
  mediaUrls,
  videoPattern,
} from "../persistence/media-paths.ts";
import {
  databaseFile,
  readRuntimeDocument,
  runtimeDatabase,
  runtimeTransaction,
  writeRuntimeDocument,
} from "../persistence/runtime.ts";
import { logWarning } from "../runtime/crash-log.ts";
import {
  hasExistingOutputFile,
  importedImageFile,
  markFreshOutputs,
  outputFileSize,
} from "./files.ts";
import { galleryFiltersTest, galleryLoraNames } from "./filters.ts";
import { compareGalleryKeys, galleryVariety } from "./order.ts";
import {
  type GalleryQuery,
  galleryIndex,
  galleryWhere,
  libraryReviewCutoff,
  sqlList,
} from "./queries.ts";
import {
  generationSettings,
  outputsFrom,
  promptTitle,
  storedAssistantRecord,
  storedChatRecord,
  storedResultSet,
  storedWritingRecord,
} from "./records.ts";

/*
 * The gallery is one `studio_gallery` row per item (persistence/gallery-rows.ts), read and written
 * in place: queries filter and order on the indexed columns derived from each row, and this module
 * adds what SQL can't see (files on disk, delete markers, searches).
 */
export type GalleryRecord = Omit<MediaItem, "dream"> & {
  dream?: DreamItem["dream"];
  ownerId?: string;
  settings?: Record<string, unknown> & { profileId?: string };
  upscale?: MediaItem["upscale"] & { progress?: unknown; error?: string };
  libraryReviewedAt?: number;
  promptId?: string;
  assistant?: unknown;
  civitai?: unknown;
  mime?: string;
  size?: number;
  hash?: string;
};
type MediaLookup = Pick<
  Partial<GalleryRecord>,
  "url" | "id" | "filename" | "outputName" | "createdAt"
>;
type GalleryVisibility = MediaLookup & Pick<Partial<GalleryRecord>, "dream" | "rating">;
type GalleryWrite = MediaLookup &
  Pick<
    Partial<GalleryRecord>,
    "preview" | "status" | "ownerId" | "parentItemId" | "resultMetadata" | "viewed" | "upscale"
  >;
export type GalleryRatingChange = GalleryRecord & { was?: GalleryRecord["rating"] | null };
type GalleryFilter = (item: GalleryRecord) => boolean;
type GalleryRank = (item: GalleryRecord) => number | undefined;
type GalleryStatus = Pick<GalleryRecord, "status" | "rating">;
type Entry = { key: string; position: Position; failed: boolean; score?: number };
type Day = { day: string; count: number; cursor: string };
type GalleryStep = undefined | Promise<boolean>;
type KeptList = {
  version: number;
  at: number;
  ranked: boolean;
  entries: Entry[];
  positions: Map<string, number>;
  timeline?: { timeZone: string; days: Day[] };
};
type PageOptions = {
  type?: string;
  limit?: number;
  cursor?: string;
  includeFailed?: boolean;
  includeDisliked?: boolean;
  uploads?: boolean;
  query?: GalleryQuery;
  filter?: GalleryFilter | null;
  filterKey?: string;
  rank?: GalleryRank | null;
  sort?: string;
  reviewSeed?: string;
  reviewCount?: boolean;
  selection?: string;
  dates?: Intl.DateTimeFormat | null;
  window?: boolean;
  beforeCursor?: string;
};
type GalleryPage = {
  items: GalleryRecord[];
  nextCursor: string;
  previousCursor?: string;
  hasMore: boolean;
  revision: number;
  totalApprox: number;
};
type RowRecord = { value: string };
type RowPosition = {
  key: string;
  gallery_ms: number | null;
  job_id: string | null;
  item_index: number;
  item_id: string | null;
};
type Position = Parameters<typeof compareGalleryKeys>[0];
type SortableRow = RowPosition & GalleryStatus & { createdAt: string };
type VarietyRow = RowPosition & RowRecord & { created_ms: number | null; eligible: number };
const facetFields = ["createdAt", "loras", "model", "modelName", "tags", "thumbnailUrl"] as const;
type GallerySummary = Record<(typeof facetFields)[number], string | number | null> & {
  key: string;
  createdAt: string;
  loras: string | null;
  tags: string | null;
};
type OwnedMedia = Pick<
  GalleryRecord,
  "ownerId" | "url" | "id" | "jobId" | "status" | "type" | "createdAt" | "durationMs" | "model"
> & {
  ownerId: string;
  elapsedMs: number | null;
  profileId: string | null;
  runMs: number | null;
  upscaleUrl: string | null;
};
type GalleryStatement<Row> = Omit<StatementSync, "all" | "get" | "iterate"> & {
  all(...params: SQLInputValue[]): Row[];
  get(...params: SQLInputValue[]): Row | undefined;
  iterate(...params: SQLInputValue[]): IterableIterator<Row>;
};

let statements: { db: DatabaseSync | null; prepared: Map<string, StatementSync> } = {
  db: null,
  prepared: new Map(),
};
function statement<Row = RowRecord>(sql: string): GalleryStatement<Row> {
  const db = runtimeDatabase(dataDir);
  if (statements.db !== db) {
    db.function("placeholder_title", { deterministic: true }, (title) =>
      Number(placeholderTitle(title)),
    );
    statements = { db, prepared: new Map() };
  }
  let prepared = statements.prepared.get(sql);
  if (!prepared) {
    prepared = db.prepare(sql);
    statements.prepared.set(sql, prepared);
  }
  return prepared as unknown as GalleryStatement<Row>;
}

// Bumped on every change clients should see, live progress included.
let galleryRevision = Date.now();
// Bumped when saved items or delete markers change, so a kept search count knows to recount.
let dataVersion = 0;

export function galleryRevisionValue() {
  return galleryRevision;
}

/** Counts saved changes (items and delete markers), not live progress: for results kept until it moves. */
export const galleryChangeCount = () => dataVersion;

function bumpRevision() {
  galleryRevision = Math.max(galleryRevision + 1, Date.now());
  return galleryRevision;
}

// Bumped by changes that can move items into, out of or across a list. Idle work's enrichment
// (titles, captions, suggestions, reviews) leaves it be: a kept list picks those up
// when it next expires. An account's lists wait only for its own changes and those of no known
// owner (delete markers).
let listVersion = 0;
let everyoneChanged = 0;
const ownerChanged = new Map<string, number>();
const listVersionFor = (query: GalleryQuery) =>
  typeof query.ownerId === "string"
    ? Math.max(everyoneChanged, ownerChanged.get(query.ownerId) ?? 0)
    : listVersion;
const enrichment = new Set([
  "caption",
  "editSteps",
  "motionIdeas",
  "nextSteps",
  "recreateSteps",
  "review",
  "suggestedPrompt",
  "title",
]);

export function invalidateGallery({
  enriched = false,
  items,
}: { enriched?: boolean; items?: readonly { ownerId?: string }[] } = {}) {
  dataVersion += 1;
  if (!enriched) {
    listVersion += 1;
    if (items) for (const item of items) ownerChanged.set(item.ownerId ?? "", listVersion);
    else everyoneChanged = listVersion;
  }
  bumpRevision();
}

/*
 * Patches shown but not saved, by gallery key: progress and previews arrive several times a second
 * per job. The next save of the item writes them, as it is read with them; a preview never is.
 */
const live = new Map<string, Partial<GalleryRecord>>();

function withLive(item: GalleryRecord) {
  const extra = live.get(galleryKey(item));
  return extra ? { ...item, ...extra } : item;
}

const parse = (row: RowRecord) => withLive(JSON.parse(row.value));

/* ----------------------------------------------------------------- Queries */

/**
 * Every item the query matches, in gallery order unless `ordered` is false (sorting a whole
 * gallery costs more than reading it), read through `galleryIndex`'s index. `sample` picks that many
 * matches at random before any record is parsed.
 */
export function galleryItems(query: GalleryQuery = {}, { ordered = true } = {}) {
  if (query.sample !== undefined) {
    const { sample, ...rest } = query;
    const { sql, params } = galleryWhere(rest);
    return statement(
      `SELECT value FROM studio_gallery WHERE rowid IN (SELECT rowid FROM studio_gallery ${galleryIndex(query)} ${sql} ORDER BY random() LIMIT ?)`,
    )
      .all(...params, sample)
      .map(parse);
  }
  const { sql, params } = galleryWhere(query);
  const limit = query.limit === undefined ? [] : [query.limit];
  return statement(
    `SELECT value FROM studio_gallery ${galleryIndex(query)} ${sql} ${ordered ? `ORDER BY ${order}` : ""} ${limit.length ? "LIMIT ?" : ""}`,
  )
    .all(...params, ...limit)
    .map(parse);
}

/**
 * Counts matching gallery items for every owner without loading their records.
 */
export function galleryCountsByOwner(query: GalleryQuery) {
  const { sql, params } = galleryWhere(query);
  return statement<{ owner: string; count: number }>(
    `SELECT owner_id AS owner, count(*) AS count FROM studio_gallery ${galleryIndex(query)} ${sql} GROUP BY owner_id`,
  ).all(...params);
}

const coverSubject = `nullif(coalesce(nullif(json_extract(value, '$.resultMetadata.title'), ''),
  nullif(json_extract(value, '$.resultSet.variation'), ''), nullif(json_extract(value, '$.title'), '')),
  json_extract(value, '$.resultSet.title'))`;

/** A chat's finished visible results grouped by recorded set ID. Text comes from each latest row. */
export function galleryChatSets(
  ownerId: string,
  type: string,
  { conversationId, turnId }: { conversationId: string; turnId?: string },
) {
  return statement<{
    id: string;
    count: number;
    at: number | null;
    title: string | null;
    subject: string | null;
    series: string | null;
    notes: string | null;
  }>(
    `SELECT set_id AS id, count(*) AS count, max(gallery_ms) AS at,
       json_extract(value, '$.resultSet.title') AS title, ${coverSubject} AS subject,
       json_extract(value, '$.resultSet.context.series') AS series,
       coalesce(nullif(json_extract(value, '$.resultSet.context.notes'), ''),
         json_extract(value, '$.resultSet.caption')) AS notes
     FROM studio_gallery INDEXED BY studio_gallery_chat
     WHERE owner_id = ? AND type = ? AND ${chatConversation} = ?
       ${turnId ? `AND ${chatTurn} = ?` : ""}
       AND ${listedChatSet}
     GROUP BY set_id ORDER BY at DESC, id`,
  ).all(ownerId, type, conversationId, ...(turnId ? [turnId] : []));
}

const listedCollections = `owner_id = ? AND type = ?
  AND unlisted = 0 AND (uploaded = 0 OR set_id IS NOT NULL) AND status = 'done' AND json_extract(value, '$.url') <> ''`;

const setTitle = "nullif(json_extract(value, '$.resultSet.title'), '')";
const chatNames = [
  "nullif(json_extract(value, '$.resultSet.context.series'), '')",
  setTitle,
  "nullif(json_extract(value, '$.resultMetadata.title'), '')",
  "nullif(json_extract(value, '$.title'), '')",
];
const chatTitle = `coalesce(${[
  ...chatNames.map((name) => `CASE WHEN NOT placeholder_title(${name}) THEN ${name} END`),
  ...chatNames,
].join(", ")})`;

const collectionOrder = {
  newest: "at DESC",
  oldest: "at",
  most: "count DESC, at DESC",
  fewest: "count, at DESC",
  name: "title COLLATE NOCASE",
  nameReverse: "title COLLATE NOCASE DESC",
};

export function galleryCollectionCounts(ownerId: string, type: string) {
  const { chats, sets } = statement<{ chats: number; sets: number }>(
    `SELECT count(DISTINCT CASE WHEN uploaded = 0 THEN ${chatConversation} END) AS chats, count(DISTINCT set_id) AS sets
      FROM studio_gallery WHERE ${listedCollections}`,
  ).get(ownerId, type)!;
  return { chats, sets };
}

/** The latest listed result covers each saved chat or set. */
export function galleryCollections(
  ownerId: string,
  type: string,
  group: string,
  search: string,
  sort: keyof typeof collectionOrder,
  offset: number,
  limit: number,
  filters: GalleryQuery,
) {
  const chats = group === "chats";
  const grouping = chats ? chatConversation : "set_id";
  // Keep the earliest useful name even as later results change the cover.
  const title = chats
    ? `first_value(name) OVER (PARTITION BY id
        ORDER BY name IS NULL, placeholder_title(name), created_ms, job_id, item_index, item_id)`
    : "name";
  const scoped = galleryWhere({
    ownerId,
    type,
    status: "done",
    ...(chats && { uploaded: false }),
    unlisted: filters.rating === "disliked",
  });
  const matches = galleryWhere(filters);
  const matched = matches.sql.slice("WHERE ".length) || "1";
  const rows = statement<{
    id: string;
    at: number | null;
    count: number;
    url: string;
    thumbnailUrl: string | null;
    playbackDurationMs: number | null;
    duration: number | string | null;
    fps: number | string | null;
    frames: number | string | null;
    title: string;
    subject: string | null;
    total: number;
  }>(
    `WITH members AS (
       SELECT ${positionColumns}, ${grouping} AS id, created_ms,
         ${chats ? chatTitle : setTitle} AS name, (${matched}) AS matched
       FROM studio_gallery
       ${scoped.sql} AND json_extract(value, '$.url') <> '' AND ${grouping} IS NOT NULL
     ), ranked AS (
       SELECT key, id, gallery_ms AS at, sum(matched) OVER (PARTITION BY id) AS count,
         ${title} AS title,
         row_number() OVER (PARTITION BY id ORDER BY matched DESC, ${order}) AS position
       FROM members
     ), collections AS (
       SELECT ranked.id, at, count,
         CASE WHEN json_extract(value, '$.upscaleActive') THEN
           coalesce(json_extract(value, '$.upscale.url'), json_extract(value, '$.url'))
           ELSE json_extract(value, '$.url') END AS url,
         CASE WHEN json_extract(value, '$.upscaleActive') THEN
           coalesce(json_extract(value, '$.upscale.thumbnailUrl'), json_extract(value, '$.thumbnailUrl'))
           ELSE json_extract(value, '$.thumbnailUrl') END AS thumbnailUrl,
         json_extract(value, '$.playbackDurationMs') AS playbackDurationMs,
         json_extract(value, '$.settings.duration') AS duration,
         json_extract(value, '$.settings.fps') AS fps,
         json_extract(value, '$.settings.frames') AS frames,
         coalesce(ranked.title, ?) AS title,
         coalesce(${coverSubject}, ${setTitle}) AS subject
       FROM ranked JOIN studio_gallery USING (key)
       WHERE position = 1 AND count > 0
     )
     SELECT id, at, count, url, thumbnailUrl, playbackDurationMs, duration, fps, frames,
       title, nullif(subject, title) AS subject,
       count(*) OVER () AS total
     FROM collections
     WHERE instr(lower(title || ' ' || coalesce(subject, '')), lower(?)) > 0
       ORDER BY ${collectionOrder[sort]}, id LIMIT ? OFFSET ?`,
  ).all(
    ...matches.params,
    ...scoped.params,
    chats ? "Untitled Chat" : "Untitled Set",
    search,
    limit + 1,
    offset,
  );
  return {
    collections: rows
      .slice(0, limit)
      .map(({ total: _total, duration, fps, frames, playbackDurationMs, ...row }) =>
        type === "video"
          ? {
              ...row,
              playbackDurationMs: playbackDurationMs ?? undefined,
              settings: { duration, fps, frames },
            }
          : row,
      ),
    total: rows[0]?.total ?? 0,
    nextOffset: rows.length > limit ? offset + limit : null,
  };
}

/** Read Dream's badge inputs without loading whole gallery records or sorting them. */
export function unseenDreamReadiness(ownerId: string) {
  const query = { ownerId, dreamState: "unseen" };
  const { sql, params } = galleryWhere(query);
  return statement<{
    key: string;
    id: string;
    type: string;
    status: string;
    dream: string;
    resultSet: string | null;
  }>(
    `SELECT key, item_id AS id, type, status, json_extract(value, '$.dream') AS dream,
         json_extract(value, '$.resultSet') AS resultSet
       FROM studio_gallery ${galleryIndex(query)} ${sql}`,
  )
    .all(...params)
    .map(({ key, id, type, status, dream, resultSet }) => ({
      id,
      type,
      status: live.get(key)?.status ?? status,
      dream: JSON.parse(dream),
      resultSet: resultSet ? JSON.parse(resultSet) : undefined,
    }));
}

const galleryBatchSize = 200;
const positionColumns = "key, gallery_ms, job_id, item_index, item_id";
const keyColumns = `${positionColumns}, value`;
const rowKey = (row: RowPosition): Position => ({
  time: row.gallery_ms,
  jobId: row.job_id,
  index: row.item_index,
  id: row.item_id,
});

/**
 * The query's rows in gallery order after the order key `after`, read a batch at a time, so a walk
 * of the whole gallery never holds all of it.
 */
function* galleryRows<Row extends RowPosition = RowPosition & RowRecord>(
  query: GalleryQuery = {},
  after: Position | null = null,
  columns = keyColumns,
): Generator<Row, void> {
  // Seek each partition through its index, then interleave the results by position.
  if (query.includeDisliked && query.unlisted === undefined) {
    const listed = galleryRows<Row>({ ...query, unlisted: false }, after, columns);
    const disliked = galleryRows<Row>({ ...query, unlisted: true }, after, columns);
    yield* interleaved([listed, disliked]);
    return;
  }
  const base = galleryWhere(query);
  const select = (conditions: string[], params: SQLInputValue[], limit: number) =>
    statement<Row>(
      `SELECT ${columns} FROM studio_gallery WHERE ${[base.sql.replace(/^WHERE /, ""), ...conditions].filter(Boolean).join(" AND ") || "1"} ORDER BY ${order} LIMIT ?`,
    ).all(...base.params, ...params, limit);
  let from = after;
  for (;;) {
    const rows = [];
    for (const branch of from ? afterKey(from) : [{ sql: [], params: [] }]) {
      rows.push(...select(branch.sql, branch.params, galleryBatchSize - rows.length));
      if (rows.length === galleryBatchSize) break;
    }
    yield* rows;
    if (rows.length < galleryBatchSize) return;
    from = rowKey(rows[rows.length - 1]);
  }
}

/** Walks in gallery order merged into one, each read as it goes. */
function* interleaved<Row extends RowPosition>(
  walks: Generator<Row, void>[],
): Generator<Row, void> {
  const heads = walks.map((walk) => ({ walk, next: walk.next() }));
  for (;;) {
    let first: (typeof heads)[number] | undefined;
    for (const head of heads)
      if (
        !head.next.done &&
        (!first ||
          first.next.done ||
          compareGalleryKeys(rowKey(head.next.value), rowKey(first.next.value)) < 0)
      )
        first = head;
    if (!first || first.next.done) return;
    yield first.next.value;
    first.next = first.walk.next();
  }
}

/**
 * The query's items in gallery order, read a batch at a time; with `unlistedFirst`, all that the
 * gallery doesn't list comes first. The order index leads with uploads and listing, so each of
 * those partitions seeks on its own and the walk merges them. With `after` (a gallery key), only
 * those after its record, or all of them once it is gone.
 */
export function* eachGalleryItem(query: GalleryQuery = {}, after?: string) {
  const from =
    after &&
    statement<RowPosition & { unlisted: number }>(
      `SELECT ${positionColumns}, unlisted FROM studio_gallery WHERE key = ?`,
    ).get(after);
  const walk = (unlisted: boolean, start: Position | null) =>
    interleaved(
      (query.uploaded === undefined ? [false, true] : [query.uploaded]).map((uploaded) =>
        galleryRows({ ...query, uploaded, unlisted }, start),
      ),
    );
  const partitions = query.unlisted === undefined ? [false, true] : [query.unlisted];
  if (!query.unlistedFirst) {
    const start = from ? rowKey(from) : null;
    for (const row of interleaved(partitions.map((unlisted) => walk(unlisted, start))))
      yield parse(row);
    return;
  }
  for (const unlisted of partitions.reverse()) {
    const resumes = from && Boolean(from.unlisted) === unlisted;
    // A walk resuming among listed records has passed every unlisted one.
    if (from && !resumes && unlisted) continue;
    for (const row of walk(unlisted, resumes ? rowKey(from) : null)) yield parse(row);
  }
}

/** Keep a read snapshot while yielding, so writes can use the server's regular connection. */
export async function* gallerySummaryRows(query: GalleryQuery) {
  const { sql, params } = galleryWhere({ ...query, unlisted: false });
  const fields = facetFields.map((name) => `${summaryFields[name]} AS ${name}`);
  const db = new DatabaseSync(databaseFile(dataDir), { readOnly: true });
  try {
    const rows = (
      db.prepare(
        `SELECT key, ${fields.join(", ")} FROM studio_gallery INDEXED BY studio_gallery_summary ${sql}`,
      ) as unknown as GalleryStatement<GallerySummary>
    ).iterate(...params);
    let count = 0;
    for (const row of rows) {
      if (++count % galleryBatchSize === 0) await yieldTurn();
      if (await checkGalleryMedia({ url: row.key, createdAt: row.createdAt }))
        yield {
          ...row,
          loras: JSON.parse(row.loras ?? "null"),
          tags: JSON.parse(row.tags ?? "null"),
        };
    }
  } finally {
    db.close();
  }
}

/** Listed, owned records for the storage summary, in batches so it can yield during a rebuild. */
export async function* galleryOwnedMedia() {
  const { createdAt, durationMs, elapsedMs, model, profileId, runMs, upscaleUrl } = summaryFields;
  const read = statement<OwnedMedia & { rowid: number; unlisted: number }>(
    `SELECT rowid, owner_id AS ownerId, key AS url, item_id AS id, job_id AS jobId, status, type,
       ${createdAt} AS createdAt, ${durationMs} AS durationMs, ${elapsedMs} AS elapsedMs,
       ${model} AS model, ${profileId} AS profileId, ${runMs} AS runMs,
       ${upscaleUrl} AS upscaleUrl, unlisted
     FROM studio_gallery WHERE rowid IN (
       SELECT rowid FROM studio_gallery WHERE rowid > ? ORDER BY rowid LIMIT ?
     ) ORDER BY rowid`,
  );
  let after = 0;
  for (;;) {
    const rows = read.all(after, galleryBatchSize);
    for (const item of rows)
      if (item.ownerId && !item.unlisted && (await checkGalleryMedia(item)))
        yield { ...item, settings: { profileId: item.profileId }, timing: { runMs: item.runMs } };
    if (rows.length < galleryBatchSize) return;
    after = rows[rows.length - 1].rowid;
    await yieldTurn();
  }
}

const pageCountColumns = new Set(["ownerId", "uploaded", "unlisted", "type", "notStatus"]);

export function countGalleryItems(query: GalleryQuery = {}) {
  const { sql, params } = galleryWhere(query);
  const index =
    galleryIndex(query) ||
    (query.uploaded !== undefined &&
    query.unlisted !== undefined &&
    Object.keys(query).every((key) => pageCountColumns.has(key))
      ? query.ownerId === undefined
        ? "INDEXED BY studio_gallery_order"
        : "INDEXED BY studio_gallery_owner_order"
      : "");
  return statement<{ count: number }>(
    `SELECT count(*) AS count FROM studio_gallery ${index} ${sql}`,
  ).get(...params)!.count;
}

export function hasGalleryItems(query: GalleryQuery = {}) {
  const { sql, params } = galleryWhere(query);
  return Boolean(statement(`SELECT 1 FROM studio_gallery ${sql} LIMIT 1`).get(...params));
}

/**
 * The first item in gallery order the query matches.
 */
export function findGalleryItem(query: GalleryQuery) {
  const { sql, params } = galleryWhere(query);
  const row = statement(`SELECT value FROM studio_gallery ${sql} ORDER BY ${order} LIMIT 1`).get(
    ...params,
  );
  return row ? parse(row) : undefined;
}

export function galleryItemByKey(key: string) {
  const row = statement("SELECT value FROM studio_gallery WHERE key = ?").get(key);
  return row ? parse(row) : undefined;
}

/** The item with an id, hidden or not; with `ownerId`, only that owner's. */
export function galleryItem(id: unknown, ownerId?: string) {
  const row = statement(
    `SELECT value FROM studio_gallery INDEXED BY studio_gallery_item
     WHERE item_id = ? ${ownerId === undefined ? "" : "AND owner_id = ?"} ORDER BY ${order} LIMIT 1`,
  ).get(String(id ?? ""), ...(ownerId === undefined ? [] : [ownerId]));
  return row ? parse(row) : undefined;
}

/** The saved versions joined by the source links, in both directions. */
export function galleryVersions(ownerId: string, itemId: string) {
  return statement(
    `WITH RECURSIVE
       ancestors(id) AS (
         SELECT ?
         UNION
         SELECT item.parent_item_id FROM ancestors
         CROSS JOIN studio_gallery AS item INDEXED BY studio_gallery_item
           ON item.item_id = ancestors.id
         WHERE item.owner_id = ? AND item.status = 'done' AND item.parent_item_id IS NOT NULL
           AND json_extract(item.value, '$.derived') IS NOT 1
       ),
       versions(id) AS (
         SELECT id FROM ancestors
         UNION
         SELECT child.item_id FROM versions
         CROSS JOIN studio_gallery AS child INDEXED BY studio_gallery_parent
           ON child.parent_item_id = versions.id
         WHERE child.owner_id = ? AND child.status = 'done' AND child.parent_item_id IS NOT NULL
           AND json_extract(child.value, '$.derived') IS NOT 1
       )
       SELECT item.value FROM versions
       CROSS JOIN studio_gallery AS item INDEXED BY studio_gallery_item
         ON item.item_id = versions.id
       WHERE item.owner_id = ? AND item.status = 'done'`,
  )
    .all(itemId, ownerId, ownerId, ownerId)
    .map(parse);
}

/** A job's items in output order, hidden ones included; with `ownerId`, only that owner's. */
export const galleryJobItems = (jobId: string, ownerId?: string) =>
  galleryItems({ jobId, ...(ownerId !== undefined && { ownerId }) }).sort(
    (a, b) => (a.index ?? 0) - (b.index ?? 0),
  );

/* ------------------------------------------------------------------ Writes */

/**
 * Saves items whole, by gallery key, replacing any saved under the same key. `enriched` says the
 * change only added idle work's enrichment, which kept lists needn't rebuild for.
 */
export function putGalleryItems(items: readonly GalleryWrite[], { enriched = false } = {}) {
  if (!items.length) return;
  // Re-saving a result keeps its edited metadata and viewed state. A new result can be copied
  // from an existing one (e.g. a video edit) or reuse its filename.
  const upsert = statement(
    `INSERT INTO studio_gallery (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = CASE
       WHEN studio_gallery.owner_id = excluded.owner_id
        AND studio_gallery.item_id IS excluded.item_id
        AND studio_gallery.job_id IS excluded.job_id
        AND studio_gallery.item_index = excluded.item_index
        AND (json_type(studio_gallery.value, '$.resultMetadata') = 'object'
          OR json_extract(studio_gallery.value, '$.viewed') IS TRUE)
       THEN json_patch(excluded.value, json_object(
         'resultMetadata', json_extract(studio_gallery.value, '$.resultMetadata'),
         'viewed', studio_gallery.value -> '$.viewed'
       ))
       ELSE excluded.value
     END`,
  );
  runtimeTransaction(dataDir, () => {
    for (const item of items) {
      const key = galleryKey(item);
      if (!key) continue;
      const { preview, resultMetadata: _metadata, viewed: _viewed, ...saved } = item;
      upsert.run(key, JSON.stringify(saved));
      if (preview && item.status === "pending") live.set(key, { preview });
      else live.delete(key);
    }
    if (!enriched) markSourcesViewed(items);
  });
  invalidateGallery({ enriched, items });
}

function markViewed(ownerId: string, id: string) {
  return statement(
    `UPDATE studio_gallery SET value = json_set(value, '$.viewed', json('true'))
      WHERE owner_id = ? AND item_id = ? AND status = 'done' AND type IN ('image', 'video')
        AND json_extract(value, '$.url') <> '' AND json_extract(value, '$.viewed') IS NOT TRUE`,
  ).run(ownerId, id).changes;
}

function markSourcesViewed(items: readonly GalleryWrite[]) {
  for (const item of items)
    if (item.status === "done" && item.url && item.parentItemId)
      markViewed(item.ownerId ?? "", item.parentItemId);
}

/** Marks an inspected result viewed, independently of review and rating. */
export function setGalleryViewed(ownerId: string, id: string) {
  const item = galleryItem(id, ownerId);
  if (
    item?.status !== "done" ||
    !["image", "video"].includes(item.type) ||
    !item.url ||
    !hasGalleryMedia(item)
  )
    return false;
  // Inspection may move a result between lists, but creates no work for the gallery enrichers.
  if (markViewed(ownerId, id)) ownerChanged.set(ownerId, ++listVersion);
  return true;
}

/** Changes only the account's title and notes on an already resolved result. */
export function setGalleryResultMetadata(
  item: GalleryRecord,
  metadata: { title: string; notes: string },
) {
  const previous = item.resultMetadata;
  if ((previous?.title ?? "") === metadata.title && (previous?.notes ?? "") === metadata.notes)
    return item;
  const { resultMetadata: _previous, ...rest } = item;
  const hasMetadata = metadata.title || metadata.notes;
  const key = galleryKey(item);
  if (hasMetadata)
    statement(
      "UPDATE studio_gallery SET value = json_set(value, '$.resultMetadata', json(?)) WHERE key = ?",
    ).run(JSON.stringify(metadata), key);
  else
    statement(
      "UPDATE studio_gallery SET value = json_remove(value, '$.resultMetadata') WHERE key = ?",
    ).run(key);
  invalidateGallery({ items: [item] });
  return hasMetadata ? { ...rest, resultMetadata: metadata } : rest;
}

/** Deletes items' records only: no files and no delete markers (removeGalleryItems does those). */
export function forgetGalleryItems(items: readonly GalleryWrite[]) {
  const keys = items.map(galleryKey).filter(Boolean);
  if (!keys.length) return;
  runtimeTransaction(dataDir, () => {
    // Historical children may be the only record of their sources being viewed.
    markSourcesViewed(items);
    statement("DELETE FROM studio_gallery WHERE key IN (SELECT value FROM json_each(?))").run(
      sqlList(keys),
    );
  });
  for (const key of keys) live.delete(key);
  invalidateGallery({ items });
}

/** Each account's result numbers (domain/result-numbers.ts), shown on its gallery items. */
export const resultNumbers = createResultNumbers({
  db: runtimeDatabase(dataDir),
  existing: (ownerId) => galleryItems({ ownerId }),
});

/*
 * Markers for outputs that were deleted or cleared, so they never come back
 * out of ComfyUI's history. Their keys are output names, and a list of what
 * was deleted should not say what was deleted: each marker is stored as a
 * keyed digest (HMAC-SHA256 under data/.gallery-marker-key), which can be
 * checked against a name but never read back into one.
 */
const markerKeyPath = path.join(dataDir, ".gallery-marker-key");
const markerPrefix = "h:";
let markerKey: Buffer | null = null;
const markerCache = new Map<string, string>();

function loadMarkerKey() {
  if (markerKey) return markerKey;
  try {
    const saved = Buffer.from(fs.readFileSync(markerKeyPath, "utf8").trim(), "base64url");
    if (saved.length === 32) return (markerKey = saved);
  } catch {
    // None yet.
  }
  markerKey = crypto.randomBytes(32);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(markerKeyPath, markerKey.toString("base64url"), { mode: 0o600 });
  return markerKey;
}

/** The stored form of a gallery key's marker. */
function markerOf(key: string) {
  const text = String(key || "");
  if (!text) return "";
  let marker = markerCache.get(text);
  if (!marker) {
    marker = `${markerPrefix}${crypto.createHmac("sha256", loadMarkerKey()).update(text).digest("base64url")}`;
    if (markerCache.size > 200000) markerCache.clear();
    markerCache.set(text, marker);
  }
  return marker;
}

let hiddenGalleryIds = loadHiddenGalleryIds();

function loadHiddenGalleryIds() {
  return new Map(Object.entries(readRuntimeDocument(dataDir, "gallery-hidden") ?? {}));
}

function persistHiddenMarkers(value: Record<string, unknown>) {
  writeRuntimeDocument(dataDir, "gallery-hidden", value);
}

function saveHiddenGalleryIds() {
  invalidateGallery();
  fs.mkdirSync(dataDir, { recursive: true });
  persistHiddenMarkers(Object.fromEntries(hiddenGalleryIds));
}

/** Clears delete markers on these items' names: a name ComfyUI reused is a new picture. */
function clearHiddenMarkers(items: readonly MediaLookup[]) {
  let cleared = false;
  for (const item of items)
    cleared = hiddenGalleryIds.delete(markerOf(galleryKey(item))) || cleared;
  if (cleared) saveHiddenGalleryIds();
}

export function hideGalleryItems(items: readonly MediaLookup[]) {
  if (!items.length) return;
  const hiddenAt = Date.now();
  for (const item of items) {
    const key = galleryKey(item);
    if (key) hiddenGalleryIds.set(markerOf(key), hiddenAt);
  }
  saveHiddenGalleryIds();
}

export function isGalleryHidden(item: MediaLookup) {
  const key = galleryKey(item);
  if (!key || !hiddenGalleryIds.size) return false;
  const marker = markerOf(key);
  if (!hiddenGalleryIds.has(marker)) return false;
  const hiddenAt = Number(hiddenGalleryIds.get(marker) || 0);
  const createdAt = Date.parse(item?.createdAt || "");
  if (hiddenAt && Number.isFinite(createdAt) && createdAt > hiddenAt) return false;
  return true;
}

function isComfyOutputItem(item: MediaLookup) {
  return Boolean(item?.url && String(item.url).startsWith("/comfy/view?"));
}

/**
 * An item the gallery doesn't list: one the person disliked, or a Dream result they have not kept,
 * which lives in Dream's own pool (domain/dream.ts).
 */
const isUnlisted = (item: Pick<Partial<GalleryRecord>, "dream" | "rating">) =>
  item?.rating === "disliked" || Boolean(item?.dream && item.dream.state !== "kept");

/** Whether an item's media is there: not deleted and its file present, listed or not. */
export function hasGalleryMedia(item: MediaLookup) {
  return galleryMediaExists(item, false);
}

export const checkGalleryMedia = (item: MediaLookup) => galleryMediaExists(item, true);

function galleryMediaExists(item: MediaLookup, cooperative: false): boolean;
function galleryMediaExists(item: MediaLookup, cooperative: boolean): boolean | Promise<boolean>;
function galleryMediaExists(item: MediaLookup, cooperative: boolean) {
  return (
    !isGalleryHidden(item) && (!isComfyOutputItem(item) || hasExistingOutputFile(item, cooperative))
  );
}

/** The items the gallery lists, with `disliked` those in its Disliked view too. */
export function filterVisibleGallery<
  Item extends MediaLookup & Pick<Partial<GalleryRecord>, "dream" | "rating">,
>(items: readonly Item[], { disliked = false } = {}) {
  return items.filter(
    (item) =>
      (!isUnlisted(item) || (disliked && item.rating === "disliked")) && hasGalleryMedia(item),
  );
}

export const checkListedGalleryMedia = (item: GalleryVisibility) =>
  !isUnlisted(item) && checkGalleryMedia(item);

/** Metadata can also be prepared for unseen results while they are in the Dream deck. */
export function visibleForResultMetadata(item: GalleryVisibility): boolean;
export function visibleForResultMetadata(
  item: GalleryVisibility,
  cooperative: true,
): boolean | Promise<boolean>;
export function visibleForResultMetadata(item: GalleryVisibility, cooperative = false) {
  return (
    (item.dream?.state === "unseen" ? Boolean(item.url) : !isUnlisted(item)) &&
    galleryMediaExists(item, cooperative)
  );
}

/** An owned Dream result available as the exact source of a new run or suggestion. */
export function unseenDreamItem(ownerId: string, itemId: string, jobId?: string) {
  const item = findGalleryItem({
    ownerId,
    jobId,
    ids: [itemId],
    dreamState: "unseen",
    status: "done",
  });
  return item?.url && hasGalleryMedia(item) ? item : undefined;
}

/**
 * Reads Dream's visible seed candidates in bounded batches and checks their media asynchronously.
 */
export async function visibleGenerationItems(query: GalleryQuery) {
  const visible = async (item: GalleryRecord) => {
    if (isUnlisted(item) || isGalleryHidden(item)) return false;
    const media = isComfyOutputItem(item) && mediaParams(item.url);
    if (!media) return true;
    const file = mediaPath(media.filename, media.subfolder);
    return Boolean(
      file &&
      (await fs.promises.stat(file).then(
        (info) => info.isFile(),
        () => false,
      )),
    );
  };
  const result: GalleryRecord[] = [];
  const add = async (items: GalleryRecord[]) => {
    const keep = await Promise.all(items.map(visible));
    for (const [i, item] of items.entries()) if (keep[i]) result.push(item);
  };
  if (query.sample !== undefined || query.limit !== undefined || query.ids) {
    await add(galleryItems(query));
  } else {
    const batch = [];
    for (const row of galleryRows(query)) {
      batch.push(parse(row));
      if (batch.length !== galleryBatchSize) continue;
      await add(batch);
      batch.length = 0;
      await yieldTurn();
    }
    await add(batch);
  }
  return result;
}

/** The visible items (filterVisibleGallery, so `disliked` too) the query matches, in gallery order. */
export const visibleGallery = (
  query: GalleryQuery = {},
  options: { ordered?: boolean; disliked?: boolean } = {},
) =>
  filterVisibleGallery(
    galleryItems(
      options.disliked ? { ...query, includeDisliked: true } : { ...query, unlisted: false },
      options,
    ),
    options,
  );

/**
 * The finished outputs made from `since` (ms), including rated items hidden from the gallery, read
 * from the runs index alone. Reading `created_ms` would load each record, so a deleted item's time
 * is read only once its key has a delete marker.
 */
export function galleryProfileOutputs(since: number) {
  return statement<{
    key: string;
    rating: MediaItem["rating"] | null;
    profileId: string | null;
    queueMs: number | null;
    runMs: number | null;
  }>(
    `SELECT key, rating,
       json_extract(value, '$.settings.profileId') AS profileId,
       json_extract(value, '$.timing.queueMs') AS queueMs,
       json_extract(value, '$.timing.runMs') AS runMs
     FROM studio_gallery INDEXED BY studio_gallery_runs
     WHERE created_ms >= ? AND status = 'done' AND (unlisted = 0 OR rating IS NOT NULL)`,
  )
    .all(since)
    .filter(
      ({ key, profileId }) =>
        profileId &&
        !isGalleryHidden({
          url: key,
          get createdAt() {
            return statement<{ at: string }>(
              "SELECT json_extract(value, '$.createdAt') AS at FROM studio_gallery WHERE key = ?",
            ).get(key)!.at;
          },
        }),
    );
}

/* ---------------------------------------------------------------- Search */

/** Searchable names, notes, prompts, captions, models and filenames on a result. */
function gallerySearchText(item: GalleryRecord) {
  if (!item || typeof item !== "object") return "";
  const settings = item.settings || {};
  return [
    item.resultMetadata?.title,
    item.resultMetadata?.notes,
    item.title,
    item.resultSet?.title,
    item.resultSet?.variation,
    item.resultSet?.caption,
    item.resultSet?.character?.name,
    item.resultSet?.context?.character?.name,
    item.resultSet?.context?.outfit?.name,
    item.resultSet?.context?.scene?.name,
    item.resultSet?.context?.series,
    item.resultSet?.context?.notes,
    item.prompt,
    item.suggestedPrompt,
    item.source?.title,
    item.negative,
    item.caption?.text,
    ...(Array.isArray(item.caption?.tags) ? item.caption.tags : []),
    item.model,
    settings.modelName,
    settings.profileId,
    settings.workflow,
    item.outputName,
    item.filename,
    ...galleryLoraNames(settings.loras),
  ]
    .filter((value) => typeof value === "string" && value)
    .join("\n")
    .toLowerCase();
}

/**
 * A gallery filter for a search: every word must appear somewhere, or the
 * image looks like the search (`near`, from domain/image-search.ts), and
 * Runs still generating pass the search and unfinished settings, but must match origin,
 * so a search never hides the progress of what is being made right now.
 * Null when there is nothing to filter by.
 */
const searchTerms = (q: unknown) =>
  String(q || "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 12);

/**
 * A search's words the gallery's JSON holds as typed, for a first pass in SQL (`contains`): none
 * unless every word is plain ASCII that JSON writes unescaped.
 */
export function searchWords(q: unknown) {
  const terms = searchTerms(q);
  return terms.every((term) => /^[\x20-\x7e]+$/.test(term) && !/["\\]/.test(term)) ? terms : [];
}

export function galleryFilter({
  q = "",
  near = null,
  lora = "",
  model = "",
  workflow = "",
  size = "",
  aspect = "",
  tag = "",
  origin = "",
}: Parameters<typeof galleryFiltersTest>[0] & { q?: string; near?: GalleryFilter | null } = {}) {
  const terms = searchTerms(q);
  const filtered = galleryFiltersTest({ lora, model, workflow, size, aspect, tag, origin });
  if (!terms.length && !filtered) return null;
  return (item: GalleryRecord) => {
    if (filtered && !filtered(item)) return false;
    if (item.status === "pending") return true;
    if (!terms.length) return true;
    const text = gallerySearchText(item);
    return terms.every((term) => text.includes(term)) || Boolean(near?.(item));
  };
}

/**
 * Rates finished gallery items by id, URL or key: "liked", "disliked" or null to clear. Returns the
 * items that changed, each with the rating it had as `was`.
 */
export function setGalleryRatings(
  keys: readonly unknown[],
  rating: MediaItem["rating"] | null,
  ownerId?: string,
) {
  const wanted = keys.map(String).filter(Boolean);
  if (!wanted.length) return [];
  const changed = galleryItems({ named: wanted, ownerId }).filter(
    (item) => item.status === "done" && (item.rating || null) !== rating,
  );
  runtimeTransaction(dataDir, () => {
    for (const item of changed) markViewed(item.ownerId ?? "", item.id);
    putGalleryItems(
      changed.map(({ rating: _rating, ...rest }) => (rating ? { ...rest, rating } : rest)),
    );
  });
  return changed.map((item) => ({
    ...item,
    rating: rating || undefined,
    ...(item.url && ["image", "video"].includes(item.type) && { viewed: true as const }),
    was: item.rating || null,
  }));
}

const libraryReviewRank = (seed: string, key: string) =>
  crypto.createHash("sha256").update(seed).update("\0").update(key).digest("hex");

/** Accept records a review without changing the rating. Undo returns the item to Review. */
export function setLibraryReviewed(
  ownerId: string,
  id: string,
  reviewed: boolean,
  nextRating?: MediaItem["rating"] | null,
) {
  const result = findGalleryItem({ ownerId, ids: [id], status: "done", includeDisliked: true });
  if (!result || !["image", "video"].includes(result.type) || !hasGalleryMedia(result))
    return false;
  const { libraryReviewedAt, rating, ...item } = result;
  const was = rating ?? null;
  const selected = nextRating === undefined ? was : nextRating;
  const ratingChanged = selected !== was;
  if (!ratingChanged && reviewed === Number(libraryReviewedAt) > libraryReviewCutoff()) return {};
  const updated = {
    ...item,
    ...(selected && { rating: selected }),
    ...(reviewed && { libraryReviewedAt: Date.now() }),
  };
  runtimeTransaction(dataDir, () => {
    markViewed(ownerId, id);
    putGalleryItems([updated]);
  });
  return { ratingChange: ratingChanged ? { ...updated, viewed: true as const, was } : undefined };
}

/* ---------------------------------------------------------------- Paging */

const cursorFor = (key: Position) => `v3|${encodeURIComponent(JSON.stringify(key))}`;

function readCursor(cursor: string): Position | null {
  if (!String(cursor).startsWith("v3|")) return null;
  try {
    return JSON.parse(decodeURIComponent(String(cursor).slice(3)));
  } catch {
    return null;
  }
}

/**
 * The rows after `key` in gallery order: the rest of the key's time, older rows, then undated ones.
 * Each is a range the order index seeks to.
 */
function afterKey(key: Position) {
  const time = key.time ?? null;
  const descending = (column: string, value: string | null) =>
    value === null
      ? { after: "0", same: `${column} IS NULL`, values: [] }
      : { after: `(${column} < ? OR ${column} IS NULL)`, same: `${column} = ?`, values: [value] };
  // Within the key's time: after its job, index and id, built from the last column out.
  let tie = "0";
  let tieParams: SQLInputValue[] = [];
  for (const column of [
    descending("item_id", key.id ?? null),
    { after: "item_index > ?", same: "item_index = ?", values: [Number(key.index) || 0] },
    descending("job_id", key.jobId ?? null),
  ]) {
    tie = `(${column.after} OR (${column.same} AND ${tie}))`;
    tieParams = [...column.values, ...column.values, ...tieParams];
  }
  return [
    {
      sql: [time === null ? "gallery_ms IS NULL" : "gallery_ms = ?", tie],
      params: [...(time === null ? [] : [time]), ...tieParams],
    },
    ...(time === null
      ? []
      : [
          { sql: ["gallery_ms < ?"], params: [time] },
          { sql: ["gallery_ms IS NULL"], params: [] },
        ]),
  ];
}

function* visibleRows(query: GalleryQuery, filter?: GalleryFilter | null, start?: Position | null) {
  for (const row of galleryRows(query, start)) {
    const item = parse(row);
    if (hasGalleryMedia(item) && (!filter || filter(item))) yield { row, item };
  }
}

/** A plain sort only needs each candidate's position, rating and visibility. */
function* sortableRows(query: GalleryQuery) {
  const columns = `${positionColumns}, rating, status, json_extract(value, '$.createdAt') AS createdAt`;
  for (const row of galleryRows<SortableRow>(query, null, columns)) {
    const item = { url: row.key, createdAt: row.createdAt, rating: row.rating, status: row.status };
    yield { row, item };
  }
}

function reviewTotal(
  query: GalleryQuery,
  filter?: GalleryFilter | null,
  rank?: GalleryRank | null,
) {
  let count = 0;
  if (filter || rank) {
    for (const { item } of visibleRows(query, filter))
      if (!rank || rank(item) !== undefined) count++;
  } else {
    const { sql, params } = galleryWhere(query);
    const rows = statement<MediaLookup>(
      `SELECT key AS url, json_extract(value, '$.createdAt') AS createdAt FROM studio_gallery ${galleryIndex(query)} ${sql}`,
    ).iterate(...params);
    for (const item of rows) if (hasGalleryMedia(item)) count++;
  }
  return count;
}

/** Number eligible results alongside those a verdict can remove, keeping their cursor positions. */
function* varietyRows(query: GalleryQuery, filter?: GalleryFilter | null) {
  const { includeDisliked, rating, unlisted, unrated, unreviewed, viewed, ...scope } = query;
  const eligible = galleryWhere({ includeDisliked, rating, unlisted, unrated, unreviewed, viewed });
  const { sql, params } = galleryWhere(scope);
  const rows = statement<VarietyRow>(
    `SELECT ${keyColumns}, created_ms, (${eligible.condition || "1"}) AS eligible
      FROM studio_gallery ${sql} ORDER BY created_ms, job_id, item_index, item_id, key`,
  ).iterate(...eligible.params, ...params);
  for (const row of rows) {
    const item = parse(row);
    if (hasGalleryMedia(item) && (!filter || filter(item))) yield { row, item };
  }
}

// Filtered and ranked lists (searches, comparisons, Find Similar) as their items' keys, so paging
// through one walks the gallery once. Each is kept until an item moves into, out of or across it,
// or a minute passes (picking up enrichment, such as a new caption a search would find).
const lists = new Map<string, KeptList>();
const keptLists = 5;
const listLifeMs = 60_000;

/** The list `filter` (and `rank`) make of the query, with an order key for each item. */
function* keptList(
  query: GalleryQuery,
  filter: GalleryFilter | null,
  filterKey: string,
  rank: GalleryRank | null,
  sort: string,
  reviewSeed: string,
  cooperative: boolean,
): Generator<GalleryStep, KeptList | undefined, boolean | undefined> {
  const name = filterKey && JSON.stringify([query, filterKey, Boolean(rank), sort, reviewSeed]);
  const kept = name && lists.get(name);
  const version = listVersionFor(query);
  if (kept && kept.version === version && Date.now() - kept.at <= listLifeMs) return kept;
  const rebuilt = () => {
    const built = name && lists.get(name);
    return built && built !== kept && built.version === version ? built : undefined;
  };
  const entries: Entry[] = [];
  const variety =
    sort === "variety" ? galleryVariety((key) => libraryReviewRank(reviewSeed, key)) : null;
  const candidates = variety
    ? varietyRows(query, filter)
    : filter || rank
      ? (function* () {
          for (const row of galleryRows(query)) yield { row, item: parse(row) };
        })()
      : sortableRows(query);
  let scanned = 0;
  for (const { row, item } of candidates) {
    if (!variety && ++scanned % galleryBatchSize === 0) {
      yield;
      if (listVersionFor(query) !== version) return;
      const built = rebuilt();
      if (built) return built;
    }
    if (!variety) {
      const exists = galleryMediaExists(item, cooperative);
      if (typeof exists === "boolean" ? !exists : !(yield exists)) continue;
      if (filter && !filter(item as GalleryRecord)) continue;
    }
    const score = rank?.(item as GalleryRecord);
    if (rank && score === undefined) continue;
    const position = rowKey(row);
    if (variety) {
      const candidate = row as VarietyRow;
      position.variety = variety(item as GalleryRecord, candidate);
      if (!candidate.eligible) continue;
    } else if (reviewSeed) position.random = libraryReviewRank(reviewSeed, row.key);
    if (sort === "liked" || sort === "disliked") position[sort] = item.rating === sort;
    entries.push({
      key: row.key,
      position,
      failed: item.status === "failed",
      score,
    });
  }
  const ranked = Boolean(rank) && !query.unreviewed;
  if (ranked) entries.sort((a, b) => b.score! - a.score!);
  else if (sort !== "newest")
    entries.sort((a, b) => compareGalleryKeys(a.position, b.position, sort));
  const positions = new Map<string, number>();
  for (const [index, entry] of entries.entries()) {
    if (index && index % galleryBatchSize === 0) {
      yield;
      if (listVersionFor(query) !== version) return;
      const built = rebuilt();
      if (built) return built;
    }
    positions.set(entry.key, index);
  }
  if (listVersionFor(query) !== version) return;
  const list = {
    version,
    at: Date.now(),
    ranked,
    entries,
    positions,
  };
  if (name) {
    lists.delete(name);
    if (lists.size >= keptLists) lists.delete(lists.keys().next().value!);
    lists.set(name, list);
  }
  return list;
}

function listedItems(entries: Entry[]) {
  if (!entries.length) return [];
  const byKey = new Map(
    statement<RowRecord & { key: string }>(
      "SELECT key, value FROM studio_gallery WHERE key IN (SELECT value FROM json_each(?))",
    )
      .all(sqlList(entries.map((entry) => entry.key)))
      .map((row) => [row.key, parse(row)]),
  );
  return entries.flatMap((entry) => {
    const item = byKey.get(entry.key);
    return item ? [item] : [];
  });
}

const listCursorFor = ({ key, position }: Entry) =>
  `k|${encodeURIComponent(key)}|${encodeURIComponent(JSON.stringify(position))}`;

/** A page cut from a kept list, on either side of its cursor. */
function listPage(
  list: KeptList,
  cursor: string,
  limit: number,
  sort: string,
  backwards: boolean,
  window: boolean,
) {
  const { ranked } = list;
  let start = 0;
  if (ranked) start = Number(/^r\|(\d+)$/.exec(cursor)?.[1] || 0);
  else if (cursor) {
    try {
      const [, key = "", position = "null"] = String(cursor).split("|").map(decodeURIComponent);
      const at = list.positions.get(key);
      if (at !== undefined) start = backwards ? at : at + 1;
      else {
        // Its item has left the list: carry on from where it stood.
        const seek = JSON.parse(position);
        const found = seek
          ? list.entries.findIndex((entry) => compareGalleryKeys(entry.position, seek, sort) > 0)
          : -1;
        start = found < 0 ? list.entries.length : found;
      }
    } catch {
      start = list.entries.length;
    }
  }
  const end = backwards ? start : Math.min(start + limit, list.entries.length);
  if (backwards) start = Math.max(0, end - limit);
  const slice = list.entries.slice(start, end);
  const last = slice.at(-1);
  const nextCursor =
    !last || end >= list.entries.length ? "" : ranked ? `r|${end}` : listCursorFor(last);
  return {
    items: listedItems(slice),
    nextCursor,
    ...(window && {
      previousCursor: start > 0 && slice.length ? listCursorFor(slice[0]) : "",
    }),
  };
}

/** The visible days and the seek position before each begins, without loading media records. */
function* galleryTimeline(
  list: KeptList,
  dates: Intl.DateTimeFormat,
  query: GalleryQuery,
): Generator<undefined, Day[] | undefined> {
  const timeZone = dates.resolvedOptions().timeZone;
  if (list.timeline?.timeZone === timeZone) return list.timeline.days;
  const days: Day[] = [];
  let previousTime: number | null = null;
  let day = "";
  for (const [index, { position }] of list.entries.entries()) {
    if (index && index % galleryBatchSize === 0) {
      yield;
      if (listVersionFor(query) !== list.version) return;
      if (list.timeline?.timeZone === timeZone) return list.timeline.days;
    }
    if (position.time !== previousTime) {
      previousTime = position.time;
      day = previousTime === null ? "" : dates.format(previousTime);
    }
    const last = days.at(-1);
    if (last?.day === day) last.count += 1;
    else days.push({ day, count: 1, cursor: index ? listCursorFor(list.entries[index - 1]) : "" });
  }
  list.timeline = { timeZone, days };
  return days;
}

type PageResult =
  | GalleryPage
  | { days: Day[]; items?: never }
  | { totalApprox: number; revision: number; items?: never };

/**
 * A page of the gallery. Use `uploads` to list uploads alone; a scoped set also lists its uploads.
 * `query` narrows it in SQL (galleryItems' fields) and `filter` tests each item in JS, with
 * `filterKey` naming everything `filter` depends on so its list is kept between pages. `rank`
 * (Find Similar) leaves out unscored items and orders by likeness. Review uses its chosen order
 * instead, with `reviewSeed` fixing the shuffle across pages.
 * `selection` reads all or only failed members of the same list in one request. `dates` indexes
 * a date-ordered list's days, and `window` pages in either direction from one of its cursors.
 */
export function pageGallery(options?: PageOptions): PageResult {
  const work = galleryPageSteps(options);
  let next = work.next();
  while (!next.done) next = work.next();
  return next.value;
}

export async function pageGalleryAsync(options: PageOptions): Promise<PageResult> {
  const work = galleryPageSteps(options, true);
  let next = work.next();
  while (!next.done) next = work.next(await (next.value ?? yieldTurn()));
  return next.value;
}

function* galleryPageSteps(
  {
    type = "",
    limit = 200,
    cursor = "",
    includeFailed = true,
    includeDisliked = false,
    uploads = false,
    query = {},
    filter = null,
    filterKey = "",
    rank = null,
    sort = "newest",
    reviewSeed = "",
    reviewCount = false,
    selection,
    dates = null,
    window = false,
    beforeCursor = "",
  }: PageOptions = {},
  cooperative = false,
): Generator<GalleryStep, PageResult, boolean | undefined> {
  const safeLimit = Math.max(1, Math.min(500, Math.trunc(Number(limit)) || 200));
  const sql = {
    ...query,
    ...(!query.setId || uploads ? { uploaded: uploads } : {}),
    ...((includeDisliked || (sort === "disliked" && !rank)) && !query.rating
      ? { includeDisliked: true }
      : { unlisted: query.rating === "disliked" }),
    ...(type && { type }),
    notStatus: [query.notStatus ?? [], "cancelled", ...(includeFailed ? [] : ["failed"])].flat(),
  };
  if (reviewCount)
    return { totalApprox: reviewTotal(sql, filter, rank), revision: galleryRevision };
  let list: KeptList | undefined;
  if (filter || rank || sort !== "newest" || dates || window) {
    for (;;) {
      list = yield* keptList(sql, filter, filterKey, rank, sort, reviewSeed, cooperative);
      if (!list) continue;
      if (!dates) break;
      const days = yield* galleryTimeline(list, dates, sql);
      if (days) return { days };
    }
  }
  if (selection) {
    const failed = selection === "failed";
    const items = list
      ? listedItems(failed ? list.entries.filter((entry) => entry.failed) : list.entries)
      : failed
        ? galleryItems({ ...sql, status: "failed" }).filter(hasGalleryMedia)
        : Array.from(visibleRows(sql), ({ item }) => item);
    return {
      items,
      nextCursor: "",
      hasMore: false,
      revision: galleryRevision,
      totalApprox: items.length,
    };
  }
  if (list) {
    const page = listPage(
      list,
      beforeCursor || cursor,
      safeLimit,
      sort,
      Boolean(beforeCursor),
      window,
    );
    return {
      ...page,
      hasMore: Boolean(page.nextCursor),
      revision: galleryRevision,
      totalApprox: list.entries.length,
    };
  }
  const items: GalleryRecord[] = [];
  let nextCursor = "";
  let previous = null;
  for (const row of galleryRows(sql, readCursor(cursor))) {
    const item = parse(row);
    const exists = galleryMediaExists(item, cooperative);
    if (!(exists instanceof Promise ? yield exists : exists)) continue;
    if (items.length === safeLimit) {
      nextCursor = cursorFor(rowKey(previous!));
      break;
    }
    items.push(item);
    previous = row;
  }
  return {
    items,
    nextCursor,
    hasMore: Boolean(nextCursor),
    revision: galleryRevision,
    totalApprox: query.unreviewed ? reviewTotal(sql) : countGalleryItems(sql),
  };
}

/* ------------------------------------------------------------------ Files */

let galleryFilesDeleted: (items: readonly GalleryWrite[]) => void = () => {};
/** Hears every gallery item whose files are deleted, so its derived data (search vectors) goes too. */
export function onGalleryFilesDeleted(listener: typeof galleryFilesDeleted) {
  galleryFilesDeleted = listener;
}

/**
 * The Extend's own clip a joined video was made from (replaceGalleryJob keeps it beside it), unless
 * a gallery item shows that clip itself.
 */
function extensionClip(item: MediaLookup) {
  const media = mediaParams(item.url);
  if (!media) return null;
  const base = /^(.+)-joined\.mp4$/.exec(media.filename)?.[1];
  const joined = base && mediaFile(media.filename, media.subfolder);
  if (!joined) return null;
  const name = fs
    .readdirSync(path.dirname(joined))
    .find((entry) => path.parse(entry).name === base && videoPattern.test(entry));
  if (!name || jobOrItem(mediaUrls(name, media.subfolder).url).length) return null;
  return mediaFile(name, media.subfolder);
}

export function deleteGalleryFiles(items: readonly GalleryWrite[]) {
  galleryFilesDeleted(items);
  let deleted = 0;
  let skipped = 0;
  for (const item of items) {
    const imported = importedImageFile(item);
    const files = new Set(imported && fs.existsSync(imported) ? [imported] : []);
    for (const url of [item.url, item.upscale?.url]) {
      const media = mediaParams(url);
      const file = media && mediaFile(media.filename, media.subfolder);
      if (file) files.add(file);
    }
    const extension = extensionClip(item);
    if (extension) files.add(extension);
    for (const file of files) {
      try {
        fs.unlinkSync(file);
        deleted += 1;
      } catch (error) {
        logWarning(
          `Could not delete a gallery file: ${error instanceof Error ? error.message : String(error)}`,
        );
        skipped += 1;
      }
    }
  }
  return { deleted, skipped };
}

/* ------------------------------------------------------- Adding and removing */

/** Deletes these gallery items at once: their files, delete markers and records. */
export function removeGalleryItems(items: readonly GalleryWrite[]) {
  const files = deleteGalleryFiles(items);
  if (!items.length) return files;
  hideGalleryItems(items);
  forgetGalleryItems(items);
  return files;
}

/** Viewer deletion for several of one owner's items. */
export function deleteOwnedGalleryItems(ownerId: string, ids: Iterable<string>) {
  const account = ownerId ? { userId: ownerId } : undefined;
  const removed = galleryItems({ ids }).filter((item) => recordBelongsToAccount(item, account));
  const files = removeGalleryItems(removed);
  return { removed: removed.map((item) => item.id), files };
}

/** Items added or put back; one with the URL or id of a saved item replaces it. */
export function addGalleryItems(items: readonly GalleryWrite[]) {
  // A name ComfyUI reused may carry a delete marker from an older image; this one is wanted.
  clearHiddenMarkers(items);
  // Just written, so a folder listing that has not caught up yet must not hide them.
  markFreshOutputs(items);
  putGalleryItems(dedupeGallery(items));
}

type HistoryNode = {
  class_type?: string;
  _meta?: { studioUpscale?: boolean };
  inputs?: Record<string, unknown> & {
    text?: string;
    unet_name?: string;
    ckpt_name?: string;
    lora_name?: string;
  };
};
export type ComfyHistoryEntry = NonNullable<Parameters<typeof outputsFrom>[1]> & {
  prompt?: [
    unknown,
    unknown,
    Record<string, HistoryNode>?,
    (Parameters<typeof generationRecord>[0] & { create_time?: number })?,
  ];
};

export function recordsFromComfyHistory(
  worker: string,
  history: Record<string, ComfyHistoryEntry> | null | undefined,
) {
  const records = [];
  for (const [promptId, item] of Object.entries(history || {})) {
    const graph = item?.prompt?.[2] || {};
    const saved = generationRecord(item?.prompt?.[3]);
    const textNodes = Object.values(graph).filter((node) => node?.class_type === "CLIPTextEncode");
    const prompt = textNodes[0]?.inputs?.text || "";
    const negative = textNodes[1]?.inputs?.text || "";
    const latentNode = Object.values(graph).find(
      (node) =>
        /Latent/i.test(node?.class_type || "") && (node?.inputs?.width || node?.inputs?.height),
    );
    const latent = latentNode?.inputs || {};
    const modelLoader = Object.values(graph).find(
      (node) => node?.inputs?.unet_name || node?.inputs?.ckpt_name,
    );
    const model = modelLoader?.inputs?.unet_name || modelLoader?.inputs?.ckpt_name || "";
    const loras = Object.values(graph)
      .flatMap((node) => {
        if (node?.class_type === "LoraLoader" && node?.inputs?.lora_name) {
          return [
            {
              name: node.inputs.lora_name,
              enabled: true,
              strength: Number(node.inputs.strength_model ?? node.inputs.strength_clip ?? 0.7),
            },
          ];
        }
        if (node?.class_type !== "Power Lora Loader (rgthree)") return [];
        return Object.entries(node.inputs || {}).flatMap(([key, input]) => {
          const value = input as { on?: boolean; lora?: string; strength?: number } | undefined;
          return /^lora_\d+$/i.test(key) && value?.on && value.lora
            ? [{ name: value.lora, enabled: true, strength: Number(value.strength ?? 0.7) }]
            : [];
        });
      })
      .slice(0, 8);
    const rawCreatedAt = Number(item?.prompt?.[3]?.create_time || Date.now());
    const createdAtMs =
      rawCreatedAt > 0 && rawCreatedAt < 1e12 ? rawCreatedAt * 1000 : rawCreatedAt;
    // Smart upscale's copy belongs to its picture; recovered on its own it would be a second tile.
    const own = Object.fromEntries(
      Object.entries(item?.outputs || {}).filter(([id]) => !graph[id]?._meta?.studioUpscale),
    );
    for (const output of outputsFrom(worker, { outputs: own })) {
      const writing = storedWritingRecord(saved.writing);
      const chat = storedChatRecord(saved.chat);
      const resultSet = storedResultSet(saved.resultSet);
      const record = {
        ...output,
        id: output.url,
        jobId: saved.jobId || promptId,
        status: "done",
        prompt: saved.prompt || prompt,
        negative: saved.negative || negative,
        filename: promptTitle(saved.prompt || prompt) || output.filename,
        outputName: output.filename,
        createdAt: saved.createdAt || new Date(createdAtMs).toISOString(),
        width: Number(saved.width || latent.width || 0),
        height: Number(saved.height || latent.height || 0),
        model: saved.model || model,
        settings: saved.settings || (loras.length ? { loras } : {}),
        // How the prompt was written (the prompt assistant, in Studio or chat) survives a rebuild from history.
        ...(storedAssistantRecord(saved.assistant)
          ? { assistant: storedAssistantRecord(saved.assistant) }
          : {}),
        ...(typeof saved.originalPrompt === "string" && saved.originalPrompt
          ? { originalPrompt: saved.originalPrompt }
          : {}),
        ...(chat ? { chat } : {}),
        ...(resultSet ? { resultSet } : {}),
        ...(writing ? { writing } : {}),
        // A rebuilt Dream result goes back to Dream's pool rather than into the gallery.
        ...(saved.dream && typeof saved.dream === "object"
          ? {
              dream: {
                state: "unseen" as const,
                prompt: String(saved.dream.prompt || ""),
                why: String(saved.dream.why || ""),
                at: String(saved.dream.at || ""),
              },
            }
          : {}),
        ...(typeof saved.ownerId === "string" && saved.ownerId ? { ownerId: saved.ownerId } : {}),
      };
      if (hasExistingOutputFile(record)) records.push(record);
    }
  }
  return records;
}

function dedupeGallery<Item extends MediaLookup>(items: readonly Item[]) {
  const seen = new Set();
  return items.filter((item) => {
    const key = item.url || item.id;
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** `queue` is the queue's records (domain/store.ts): a tile's job runs while its record is unfinished. */
export function cleanupGalleryState(
  queue: { unfinished(ownerId: string, jobId: string): boolean },
  query: GalleryQuery = {},
) {
  const { sql, params } = galleryWhere(query);
  const scope = sql ? `${sql} AND` : "WHERE";
  const open =
    query.jobId !== undefined
      ? statement(
          `SELECT value FROM studio_gallery INDEXED BY studio_gallery_job
           ${scope} (status = 'pending' OR upscale_status = 'running')`,
        ).all(...params)
      : statement(
          `SELECT value FROM studio_gallery INDEXED BY studio_gallery_status ${scope} status = 'pending'
           UNION ALL SELECT value FROM studio_gallery INDEXED BY studio_gallery_upscale
           ${scope} upscale_status = 'running' AND status IS NOT 'pending'`,
        ).all(...params, ...params);
  if (!open.length) return;
  const jobs = new Map<string, { unfinished: boolean; hasResults?: boolean }>();
  const jobState = (ownerId: string, jobId?: string) => {
    const key = JSON.stringify([ownerId, jobId]);
    let state = jobs.get(key);
    if (!state) {
      state = { unfinished: queue.unfinished(ownerId, jobId!) };
      jobs.set(key, state);
    }
    return state;
  };
  const updated = [];
  const removed = [];
  for (const row of open) {
    const before = parse(row);
    const ownerId = before.ownerId || "";
    let item = before;
    // An upscale whose job is no longer unfinished (or was never recorded) is not running anymore.
    if (item.upscale?.status === "running" && !jobState(ownerId, item.upscale.jobId).unfinished)
      item = { ...item, upscale: { ...item.upscale, status: "cancelled", progress: null } };
    if (item.status === "pending" && item.jobId) {
      const state = jobState(ownerId, item.jobId);
      // A job still unfinished after a restart waits for recovery; a tile without one never arrives.
      if (!state.unfinished)
        item = { ...item, status: "failed", filename: "Generation interrupted" };
      else {
        state.hasResults ??= hasGalleryItems({ ownerId, jobId: item.jobId, status: "done" });
        if (state.hasResults) {
          removed.push(item);
          continue;
        }
      }
    }
    if (item !== before) updated.push(item);
  }
  forgetGalleryItems(removed);
  putGalleryItems(updated);
}

/** An Extend that could not be joined onto its video: the run fails rather than saving it apart. */
const extendFailure = (reason: string) =>
  Object.assign(new Error(`Studio couldn't add this extension to its video: ${reason}`), {
    extendFailed: true,
  });

type JobMediaInput = Parameters<typeof generationSettings>[0] & {
  refusedPrompt?: string;
  originalPrompt?: string;
  referenceAssets?: ({ assetId?: string } | null)[];
  writing?: { title?: unknown };
  dream?: GalleryRecord["dream"] & { videoTotalSeconds?: number };
  chat?: GalleryRecord["chat"];
};
type JobMediaDetails = {
  startedAt?: number;
  ownerId?: string;
  promptId?: string;
  timing?: GalleryRecord["timing"];
};

type SavedOutput = QueueMedia & { filename?: string; type?: string; seed?: number | string | null };

export async function replaceGalleryJob(
  id: string,
  outputs: SavedOutput[],
  body: JobMediaInput,
  jobs: { get(id: string): JobMediaDetails | undefined },
  status = "done",
) {
  const title = promptTitle(body.prompt);
  const job = jobs.get(id) || {};
  const durationMs = job.startedAt ? Date.now() - job.startedAt : 0;
  // The server-owned owner travels from the pending tiles to the finished outputs.
  const ownerId = body.ownerId || job.ownerId || "";
  const existing = galleryJobItems(id, ownerId);
  const completed = await Promise.all(
    outputs.map(async (output, index) => {
      const { seed, ...saved } = output;
      let item = saved;
      // The saved file's own size: a graph can draw at its reference's size rather than the one asked for.
      let size = null;
      if (typeof item.url === "string" && item.url.startsWith("/comfy/view?")) {
        const params = new URLSearchParams(item.url.slice(item.url.indexOf("?") + 1));
        const subfolder = params.get("subfolder") || "";
        let file = localOutputFile(
          params.get("filename") || "",
          subfolder,
          params.get("type") || "output",
        );
        if (file && item.type === "image") size = await outputFileSize(file, item.type);
        else if (file) {
          const { joinClips } = await import("./video-previews.ts");
          // An Extend (a run started from a video's frame) is saved joined onto that video, so each
          // one makes it longer; it never saves as a clip of its own. Only the first reference is
          // what the run was made from (shared/versions.ts). The extension's own file stays, so a
          // retried save or a provider's recorded output still finds it.
          const { frameSourceFile } = await import("../reference/references.ts");
          const from =
            status === "done" && frameSourceFile(body.referenceAssets?.[0]?.assetId ?? "", ownerId);
          if (from && from.at !== 0) {
            if (!from.file)
              throw extendFailure("the video it continues is no longer in the gallery");
            const name = `${path.parse(file).name}-joined.mp4`;
            const joined = mediaPath(name, subfolder);
            if (!joined) throw extendFailure("the joined file could not be saved");
            try {
              if (!fs.existsSync(joined))
                await joinClips(from.file, file, joined, from.at, body.dream?.videoTotalSeconds);
            } catch (error) {
              await fs.promises.rm(joined, { force: true });
              throw extendFailure(error instanceof Error ? error.message : String(error));
            }
            item = { ...item, ...mediaUrls(name, subfolder), filename: name };
            file = joined;
          }
          size = await outputFileSize(file, item.type);
        }
      }
      const customTitle = replyTitle(body.writing?.title);
      return {
        ...item,
        id: item.url,
        jobId: id,
        ...(ownerId ? { ownerId } : {}),
        status,
        prompt: body.prompt || "",
        negative: body.negative || "",
        // The prompt a provider's moderation refused before the assistant rewrote it as `prompt`.
        ...(body.refusedPrompt ? { refusedPrompt: body.refusedPrompt } : {}),
        // What was typed before the prompt assistant rewrote it as `prompt`.
        ...(body.originalPrompt ? { originalPrompt: body.originalPrompt } : {}),
        // What MCP removed from the prompt for the account's Taste exclusions.
        ...(Array.isArray(body.excluded) ? { excluded: body.excluded.map(String) } : {}),
        filename: title || item.filename,
        createdAt: existing[index]?.createdAt || new Date().toISOString(),
        ...(body.galleryAt ? { galleryAt: body.galleryAt } : {}),
        durationMs,
        ...(item.type === "video" && size && "durationMs" in size && size.durationMs
          ? { playbackDurationMs: size.durationMs }
          : {}),
        // How long ComfyUI itself took, without waiting in its queue.
        ...(job.timing ? { timing: job.timing } : {}),
        // An inpaint result is the whole original picture, whatever size the crop sampled at.
        width: Number(size?.width || body.inpaint?.image?.width || body.width || 0),
        height: Number(size?.height || body.inpaint?.image?.height || body.height || 0),
        model: body.model || "",
        settings: generationSettings(seed == null ? body : { ...body, seed }),
        ...(body.assistant ? { assistant: body.assistant } : {}),
        ...(storedWritingRecord(body.writing)
          ? { writing: storedWritingRecord(body.writing) }
          : {}),
        // A title the writing stage gave with the prompt; domain/titles.ts writes the rest.
        ...(customTitle ? { title: customTitle } : {}),
        ...(body.chat ? { chat: body.chat } : {}),
        ...(storedResultSet(body.resultSet) ? { resultSet: storedResultSet(body.resultSet) } : {}),
        ...(body.dream ? { dream: body.dream } : {}),
        outputName: item.filename,
        promptId: job.promptId || "",
        index,
      };
    }),
  );
  // ComfyUI numbers a new file one past the highest existing one, so deleting
  // the newest image hands its name to the next. A delete marker on that name
  // is for the old picture: without this, a run started before the delete
  // (so "created" earlier than it) vanished the moment it finished.
  if (status === "done") {
    markFreshOutputs(completed);
    clearHiddenMarkers(completed);
  }
  const kept = new Set(completed.map(galleryKey));
  forgetGalleryItems(existing.filter((item) => !kept.has(galleryKey(item))));
  putGalleryItems(dedupeGallery(completed));
  return completed;
}

/** The items `id` names: a job's, or the one item with that id or URL. */
const jobOrItem = (id: string) =>
  statement(
    `SELECT value FROM studio_gallery WHERE job_id = ? OR item_id = ? OR key = ? ORDER BY ${order}`,
  )
    .all(id, id, id)
    .map(parse);

/**
 * Patches a job's items (or the one item with that id or URL). With `persist: false` the patch is
 * only shown until the item's next save: for progress, which arrives several times a second.
 */
export function updateGalleryJob(
  id: string,
  patch: Partial<GalleryRecord> & Record<string, unknown>,
  options: { persist?: boolean } = {},
) {
  const items = jobOrItem(id);
  if (!items.length) return false;
  // Compare the patched fields only: a preview is a large base64 string.
  const fields = Object.entries(patch).map(
    ([key, value]) => [key as keyof GalleryRecord, JSON.stringify(value)] as const,
  );
  const updated = items
    .filter((item) => !fields.every(([key, encoded]) => JSON.stringify(item[key]) === encoded))
    .map((item) => ({ ...item, ...patch }));
  if (!updated.length) return true;
  if (options.persist !== false)
    putGalleryItems(updated, { enriched: Object.keys(patch).every((key) => enrichment.has(key)) });
  else {
    for (const item of updated) {
      const key = galleryKey(item);
      live.set(key, { ...live.get(key), ...patch });
    }
    bumpRevision();
  }
  return true;
}

/** Shows a running job's previews on its tiles, by output index; never saved. */
export function updateGalleryJobPreviews(id: string, previews: string[] = []) {
  if (!Array.isArray(previews) || !previews.length) return false;
  let shown = false;
  galleryJobItems(id).forEach((item, position) => {
    const preview = previews[Number.isInteger(item.index) ? item.index! : position];
    if (!preview || item.preview === preview) return;
    const key = galleryKey(item);
    live.set(key, { ...live.get(key), preview });
    shown = true;
  });
  if (shown) bumpRevision();
  return shown;
}
