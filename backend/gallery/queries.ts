import type { SQLInputValue } from "node:sqlite";

import {
  chatConversation,
  chatTurn,
  dreamArm,
  dreamPair,
  dreamProject,
  dreamState,
} from "../persistence/gallery-rows.ts";

type Id = string | number;
type Values = string | readonly string[];

export type GalleryQuery = {
  before?: number;
  comparison?: { compared: boolean; items: Iterable<Id>; jobs: Iterable<Id> };
  contains?: readonly string[];
  conversationIds?: Iterable<Id>;
  downstream?: boolean;
  dreamArm?: Values;
  dreamDecidedSince?: string;
  dreamDraft?: string;
  dreamPair?: boolean;
  dreamPassReason?: string;
  dreamProject?: string;
  dreamState?: Values;
  idPrefix?: string;
  ids?: Iterable<Id>;
  includeDisliked?: boolean;
  jobId?: Id;
  jobIds?: Iterable<Id>;
  liked?: boolean;
  limit?: number;
  named?: Iterable<Id>;
  notDream?: boolean;
  notDreamArm?: string;
  notStatus?: Values;
  orKeys?: Iterable<string>;
  ownGeneration?: boolean;
  ownerId?: string;
  prompt?: string;
  promptedProfiles?: Iterable<string>;
  rating?: string;
  sample?: number;
  setId?: string;
  since?: number;
  status?: Values;
  titled?: boolean;
  turnId?: Id;
  type?: string;
  unlisted?: boolean;
  unlistedFirst?: boolean;
  unrated?: boolean;
  unreviewed?: boolean;
  uploaded?: boolean;
  viewed?: boolean;
  withoutResultMenus?: boolean;
};

export const sqlList = (values: Iterable<unknown>) => JSON.stringify([...values].map(String));
export const libraryReviewCutoff = () => Date.now() - 30 * 24 * 60 * 60 * 1000;
const unreviewedMedia = "coalesce(json_extract(value, '$.libraryReviewedAt'), 0) <= ?";
const viewedMedia = `(json_extract(studio_gallery.value, '$.viewed') IS TRUE
  OR studio_gallery.rating IS NOT NULL
  OR json_extract(studio_gallery.value, '$.libraryReviewedAt') IS NOT NULL
  OR EXISTS (SELECT 1 FROM studio_gallery AS child
    WHERE child.owner_id = studio_gallery.owner_id AND child.parent_item_id = studio_gallery.item_id
      AND child.status = 'done' AND json_extract(child.value, '$.url') <> ''))`;

/**
 * The SQL for a gallery query: each field narrows the rows. `ownerId` is exact ("" is the
 * single-user owner); `unlisted` keeps (or leaves out) what the gallery doesn't list: disliked items
 * and Dream's pool; `rating` is "liked" or "disliked"; `status`, `notStatus` and `dreamState` take
 * one or several; `dreamArm` keeps Dream results whose arm starts with one of its prefixes,
 * `notDreamArm` leaves out one arm, `notDream` every Dream result, and `dreamPair` keeps (or leaves out) comparison sides; `liked` keeps
 * the owner's liked items and kept Dream results; `conversationIds` match the chats that asked for
 * items and `turnId` one turn of a chat; `ids` match items' ids, `named` their id, URL or gallery key
 * and `idPrefix` the start of their id; `since` keeps items made from then on (ms) and every
 * pending one, `before` those made by then; `limit` (galleryItems) reads only that many; `prompt` matches the prompt exactly and `titled` keeps
 * items with a title; `downstream` keeps (or leaves out) items something finished was made from.
 */
export function galleryWhere(query: GalleryQuery = {}) {
  const terms: string[] = [];
  const params: SQLInputValue[] = [];
  const add = (sql: string, ...values: SQLInputValue[]) => {
    terms.push(sql);
    params.push(...values);
  };
  if (query.ownerId !== undefined) add("owner_id = ?", String(query.ownerId));
  if (query.uploaded !== undefined) add("uploaded = ?", query.uploaded ? 1 : 0);
  if (query.unlisted !== undefined) add("unlisted = ?", query.unlisted ? 1 : 0);
  if (query.includeDisliked && query.unlisted !== false) {
    const disliked = `rating = 'disliked' AND (json_type(value, '$.dream') IS NOT 'object' OR ${dreamState} = 'kept')`;
    add(query.unlisted ? disliked : `(unlisted = 0 OR (${disliked}))`);
  }
  if (query.type) add("type = ?", query.type);
  if (query.jobId !== undefined) add("job_id = ?", String(query.jobId));
  if (query.jobIds) add("job_id IN (SELECT value FROM json_each(?))", sqlList(query.jobIds));
  if (query.comparison) {
    const { compared, items, jobs } = query.comparison;
    add(
      `${compared ? "" : "NOT "}(item_id IN (SELECT value FROM json_each(?)) IS TRUE OR job_id IN (SELECT value FROM json_each(?)) IS TRUE OR ${dreamPair} IS NOT NULL)`,
      sqlList(items),
      sqlList(jobs),
    );
  }
  if (query.ownGeneration) {
    const profiles = query.promptedProfiles;
    add(
      `EXISTS (SELECT 1 FROM studio_queue AS job WHERE job.id = studio_gallery.job_id AND job.owner_id = studio_gallery.owner_id${profiles ? " AND job.prompted AND job.profile_id IN (SELECT value FROM json_each(?))" : ""})`,
      ...(profiles ? [sqlList(profiles)] : []),
    );
  }
  if (query.setId) add("set_id = ?", query.setId);
  if (query.withoutResultMenus)
    add(`(
      coalesce(json_array_length(value, '$.nextSteps.steps'), 0) = 0
      OR (type = 'image' AND (
        coalesce(json_array_length(value, '$.editSteps.steps'), 0) = 0
        OR coalesce(json_array_length(value, '$.recreateSteps.steps'), 0) = 0
        OR coalesce(json_array_length(value, '$.motionIdeas.steps'), 0) = 0
      ))
    )`);
  if (query.rating) add("rating = ?", query.rating);
  if (query.unrated) add("rating IS NULL");
  if (query.unreviewed) add(unreviewedMedia, libraryReviewCutoff());
  if (query.viewed !== undefined) add(`${query.viewed ? "" : "NOT "}${viewedMedia}`);
  if (query.downstream !== undefined)
    add(`${query.downstream ? "" : "NOT "}EXISTS (SELECT 1 FROM studio_gallery AS child
      WHERE child.owner_id = studio_gallery.owner_id AND child.parent_item_id = studio_gallery.item_id
        AND child.status = 'done')`);
  if (query.status !== undefined)
    add("status IN (SELECT value FROM json_each(?))", sqlList([query.status].flat()));
  if (query.notStatus !== undefined)
    add("status NOT IN (SELECT value FROM json_each(?))", sqlList([query.notStatus].flat()));
  if (query.dreamState !== undefined) {
    const states = [query.dreamState].flat();
    add(`${dreamState} IN (${states.map(() => "?").join(", ")})`, ...states);
  }
  if (query.dreamDraft !== undefined)
    add("json_extract(value, '$.dream.draft') = ?", query.dreamDraft);
  if (query.dreamPassReason)
    add("json_extract(value, '$.dream.passReason') = ?", query.dreamPassReason);
  if (query.dreamDecidedSince)
    add("json_extract(value, '$.dream.decidedAt') >= ?", query.dreamDecidedSince);
  if (query.dreamProject !== undefined) add(`${dreamProject} = ?`, query.dreamProject);
  if (query.dreamArm !== undefined) {
    const prefixes = [query.dreamArm].flat();
    add(
      `(${prefixes.map(() => `substr(${dreamArm}, 1, length(?)) = ?`).join(" OR ")})`,
      ...prefixes.flatMap((prefix) => [prefix, prefix]),
    );
  }
  if (query.notDreamArm !== undefined) add(`${dreamArm} IS NOT ?`, query.notDreamArm);
  if (query.notDream) add("json_type(value, '$.dream') IS NOT 'object'");
  if (query.dreamPair !== undefined) add(`${dreamPair} IS ${query.dreamPair ? "NOT " : ""}NULL`);
  // Liked and kept rows are each read through their own index.
  if (query.liked)
    add(
      `rowid IN (SELECT rowid FROM studio_gallery INDEXED BY studio_gallery_owner_rating WHERE owner_id = ? AND rating = 'liked' UNION ALL SELECT rowid FROM studio_gallery WHERE ${dreamState} = 'kept' AND owner_id = ?)`,
      String(query.ownerId),
      String(query.ownerId),
    );
  if (query.conversationIds)
    add(`${chatConversation} IN (SELECT value FROM json_each(?))`, sqlList(query.conversationIds));
  if (query.turnId) add(`${chatTurn} = ?`, String(query.turnId));
  // Words found in the row's own JSON (lowercased by SQLite, ASCII only): a cheap first pass a
  // search's filter confirms. Pending rows always pass, as searches never hide work in progress,
  // as do those keyed in `orKeys` (images that look like the search).
  if (query.contains?.length)
    add(
      `(status = 'pending' OR (${query.contains.map(() => "instr(lower(value), ?) > 0").join(" AND ")})${query.orKeys ? " OR key IN (SELECT value FROM json_each(?))" : ""})`,
      ...query.contains,
      ...(query.orKeys ? [sqlList(query.orKeys)] : []),
    );
  if (query.prompt !== undefined) add("json_extract(value, '$.prompt') = ?", query.prompt);
  if (query.titled) add("json_extract(value, '$.title') IS NOT NULL");
  if (query.since && query.rating && query.ownerId !== undefined && query.status === "done") {
    add("created_ms >= ?", Number(query.since));
  } else if (query.since) {
    const pending =
      (query.status === undefined || [query.status].flat().includes("pending")) &&
      ![query.notStatus].flat().includes("pending");
    // Recent rows by seeking the times index: a walk in gallery order would otherwise read each
    // older record's JSON for its time, all of them once it has passed the recent ones. Pending rows
    // are a second seek, as an OR across columns would walk the whole gallery for a few recent items.
    const recent =
      "SELECT rowid FROM studio_gallery INDEXED BY studio_gallery_created WHERE created_ms >= ?";
    add(
      pending
        ? `rowid IN (SELECT rowid FROM studio_gallery INDEXED BY studio_gallery_status WHERE status = 'pending' UNION ${recent})`
        : `rowid IN (${recent})`,
      Number(query.since),
    );
  }
  if (query.before !== undefined) add("created_ms <= ?", Number(query.before));
  if (query.idPrefix)
    add("item_id >= ? AND item_id < ?", query.idPrefix, `${query.idPrefix}\uffff`);
  if (query.ids) add("item_id IN (SELECT value FROM json_each(?))", sqlList(query.ids));
  if (query.named)
    add(
      "(item_id IN (SELECT value FROM json_each(?)) OR key IN (SELECT value FROM json_each(?)))",
      sqlList(query.named),
      sqlList(query.named),
    );
  const condition = terms.join(" AND ");
  return { sql: condition ? `WHERE ${condition}` : "", params, condition };
}

/**
 * The index a query reads: for unfinished states the status index, as its statistics say each
 * status is common (most items are done), and for Dream states the Dream index.
 */
export function galleryIndex(query: GalleryQuery) {
  if (query.dreamProject !== undefined) return "INDEXED BY studio_gallery_dream_project";
  if (query.dreamState !== undefined) return "INDEXED BY studio_gallery_dream";
  if (query.ownerId !== undefined && query.rating && !query.ids)
    return "INDEXED BY studio_gallery_owner_rating";
  const unfinished = query.status !== undefined && ![query.status].flat().includes("done");
  return unfinished ? "INDEXED BY studio_gallery_status" : "";
}
