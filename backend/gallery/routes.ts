import crypto from "node:crypto";
import fs from "node:fs";

import type { Express, Request } from "express";

import type { comparisonMemberIds } from "../../shared/compare.ts";
import {
  type GalleryCollectionSort,
  galleryCollectionSortLabels,
  gallerySortLabels,
  seededReviewSort,
} from "../../shared/gallery-sort.ts";
import { terminalStatuses } from "../../shared/queue.ts";
import { resultDisplayTitle, resultMetadataLimits } from "../../shared/result-metadata.ts";
import {
  ownedQuery,
  ownerIdForRequest,
  recordBelongsToAccount,
  recordsForRequest,
} from "../account/account-ownership.ts";
import { accountPreferences } from "../account/account-preferences.ts";
import { type RouteAccount, type RouteRun, directRoute } from "../domain/direct-route.ts";
import {
  type SimilarStrictness,
  type createImageSearch,
  similarThresholds,
} from "../domain/image-search.ts";
import { type Store, queuePriority } from "../domain/store.ts";
import { adminRefusal } from "../http/route-access.ts";
import { galleryKey } from "../persistence/gallery-rows.ts";
import { mediaParams, mediaPath } from "../persistence/media-paths.ts";
import { galleryStats } from "../runtime/stats.ts";
import { exportFilename, sendGalleryExport } from "./export.ts";
import { galleryAspects, galleryLoraNames, gallerySizeBands, topCaptionTags } from "./filters.ts";
import { compareGalleryItems } from "./order.ts";
import type { GalleryQuery } from "./queries.ts";
import { failedQueueItem, listedRecord, makePendingItems, storedChatRecord } from "./records.ts";
import type { GalleryRatingChange } from "./store.ts";
import {
  checkGalleryMedia,
  cleanupGalleryState,
  filterVisibleGallery,
  forgetGalleryItems,
  galleryChangeCount,
  galleryChatSets,
  galleryCollectionCounts,
  galleryCollections,
  galleryCountsByOwner,
  galleryFilter,
  galleryItem,
  galleryItems,
  galleryJobItems,
  galleryOwnedMedia,
  galleryRevisionValue,
  gallerySummaryRows,
  galleryVersions,
  hasGalleryMedia,
  hideGalleryItems,
  pageGallery,
  pageGalleryAsync,
  removeGalleryItems,
  resultNumbers,
  searchWords,
  setGalleryRatings,
  setGalleryResultMetadata,
  setGalleryViewed,
  setLibraryReviewed,
  visibleGallery,
} from "./store.ts";

type GalleryItem = ReturnType<typeof galleryItems>[number];
type GalleryRequest = Request & { studioAccount?: RouteAccount };
type AccountRequest = Pick<GalleryRequest, "studioAccount">;
type ImageSearch = ReturnType<typeof createImageSearch>;
type ComparisonMembers = ReturnType<typeof comparisonMemberIds>;
type Rated = (req: AccountRequest, items: GalleryRatingChange[], issue: string) => void;
type Deleted = (req: AccountRequest, items: GalleryItem[]) => void;

const unique = (values: unknown[]) =>
  [
    ...new Set(
      values.filter((value): value is string => typeof value === "string" && !!value.trim()),
    ),
  ].sort((a, b) => a.localeCompare(b));

/** The selection bar needs action and lineage data, without the gallery's display data. */
function selectionRecord(item: GalleryItem) {
  const {
    id,
    jobId,
    index,
    status,
    type,
    url,
    width,
    height,
    rating,
    uploaded,
    suggestedPrompt,
    caption,
    prompt,
    negative,
    settings,
    model,
    filename,
    outputName,
    parentItemId,
    derived,
    upscaleActive,
    upscale,
  } = item;
  return {
    id,
    jobId,
    index,
    status,
    type,
    url,
    width,
    height,
    rating,
    uploaded,
    suggestedPrompt,
    ...(uploaded && caption?.text && { caption: { text: caption.text } }),
    title: item.resultSet?.variation || item.title,
    prompt,
    negative,
    settings,
    model,
    filename,
    outputName,
    parentItemId,
    derived,
    upscaleActive,
    ...(upscaleActive && upscale?.url && { upscale: { url: upscale.url } }),
  };
}

/** Finished tiles carry the image, labels and fields shared by selection actions. */
function galleryTile(item: GalleryItem & { number?: number }, compared: boolean) {
  if (item.status !== "done") return { ...listedRecord(item), ...(compared && { compared }) };
  const {
    id,
    jobId,
    index,
    number,
    url,
    thumbnailUrl,
    type,
    status,
    width,
    height,
    createdAt,
    galleryAt,
    rating,
    viewed,
    uploaded,
    model,
    filename,
    outputName,
    chat,
    parentItemId,
    parentJobId,
    derived,
    resultSet,
    dream,
    source,
    settings,
    playbackDurationMs,
    upscale,
    upscaleActive,
  } = listedRecord(item);
  return {
    id,
    jobId,
    index,
    number,
    url,
    thumbnailUrl,
    type,
    status,
    width,
    height,
    createdAt,
    galleryAt,
    rating,
    viewed,
    uploaded,
    model,
    filename,
    outputName,
    chat,
    parentItemId,
    parentJobId,
    derived,
    playbackDurationMs,
    upscale,
    upscaleActive,
    source,
    title: resultDisplayTitle(item),
    ...(compared && { compared }),
    ...(item.resultMetadata?.title && { resultMetadata: { title: item.resultMetadata.title } }),
    ...(resultSet && {
      resultSet: {
        id: resultSet.id,
        index: resultSet.index,
        title: resultSet.title,
        source: resultSet.source,
        variation: resultSet.variation,
        caption: resultSet.caption,
      },
    }),
    ...(dream && {
      dream: { state: dream.state, arm: dream.arm, pair: dream.pair, projectId: dream.projectId },
    }),
    ...(settings && {
      settings: {
        profileName: settings.profileName,
        profileId: settings.profileId,
        modelName: settings.modelName,
        model: settings.model,
        // What tells related tiles apart under them.
        steps: settings.steps,
        cfg: settings.cfg,
        seed: settings.seed,
        loras: settings.loras,
        duration: settings.duration,
        fps: settings.fps,
        frames: settings.frames,
      },
    }),
    ...(uploaded && {
      prompt: item.prompt,
      suggestedPrompt: item.suggestedPrompt,
      ...(item.caption && { caption: { text: item.caption.text } }),
    }),
  };
}

// Summaries of an account's whole gallery cost a walk over it, so each is kept until it changes,
// and while results keep arriving it is rebuilt at most once a minute: a filter menu a minute behind
// is fine, a walk after every result is not.
const summaries = new Map<string, { changes: number; at: number; value: Promise<unknown> }>();
const keptSummaries = 20;
const summaryMs = 60_000;

/** `build(rows)` over gallerySummaryRows of the request's own items the query narrows, kept as above. */
function ownedSummary<Result>(
  req: AccountRequest,
  name: string,
  query: GalleryQuery,
  build: (rows: ReturnType<typeof gallerySummaryRows> | []) => Promise<Result>,
) {
  const owned = ownedQuery(req.studioAccount);
  const key = JSON.stringify([name, owned, query]);
  const kept = summaries.get(key);
  const changes = galleryChangeCount();
  if (kept && (kept.changes === changes || Date.now() - kept.at < summaryMs))
    return kept.value as Promise<Result>;
  summaries.delete(key);
  if (summaries.size >= keptSummaries) summaries.delete(summaries.keys().next().value!);
  const summary = {
    changes,
    at: Infinity,
    value: build(owned ? gallerySummaryRows({ ...owned, ...query }) : []).then(
      (value) => {
        summary.at = Date.now();
        return value;
      },
      (error) => {
        if (summaries.get(key) === summary) summaries.delete(key);
        throw error;
      },
    ),
  };
  summaries.set(key, summary);
  return summary.value;
}

export function galleryJobResponse(
  store: Pick<Store, "unfinished">,
  account: RouteAccount,
  id: string,
  settings = false,
) {
  const owned = ownedQuery(account);
  if (!owned) return { status: 200, payload: { items: [] } };
  cleanupGalleryState(store, { ...owned, jobId: id });
  const items = resultNumbers.numbered(
    filterVisibleGallery(
      galleryJobItems(id).filter(
        (item) =>
          recordBelongsToAccount(item, account) && (!item.dream || item.dream.state === "kept"),
      ),
      { disliked: true },
    ),
  );
  const fields = [
    "id",
    "jobId",
    "index",
    "number",
    "rating",
    "resultMetadata",
    "status",
    "title",
    "type",
    "url",
    ...(settings
      ? (["prompt", "negative", "width", "height", "settings", "assistant", "resultSet"] as const)
      : []),
  ] as const;
  return {
    status: 200,
    payload: {
      items: items.map((item) =>
        Object.fromEntries(fields.filter((key) => key in item).map((key) => [key, item[key]])),
      ),
    },
  };
}

/**
 * `near(q)` resolves to a test for items that look like the search (domain/image-search.ts), or null; `similar(item, strictness)`
 * scores items by how alike they look to it, or is null when it can't.
 */
export function registerGalleryReadRoutes(
  app: Express,
  {
    near,
    similar,
    store,
    comparisonMembers = () => undefined,
    resultLink,
  }: Pick<ImageSearch, "near" | "similar"> & {
    store: Pick<Store, "job" | "openJobs" | "unfinished">;
    comparisonMembers?(ownerId: string): ComparisonMembers | undefined;
    resultLink(ownerId: string, item: GalleryItem): string;
  },
) {
  /**
   * A gallery search from the query string, or null. `lora`, `model`, `size`,
   * `aspect`, `origin` and `tag` may repeat (any of them matches); `q` and `workflow` are
   * single values.
   */
  const one = (value: unknown) =>
    String((Array.isArray(value) ? value[0] : value) ?? "").slice(0, 200);

  const reviewSeedPattern = /^[-\w]{1,64}$/;
  const many = (value: unknown) =>
    (Array.isArray(value) ? value : [value])
      .map((item) => String(item ?? "").slice(0, 200))
      .filter(Boolean)
      .slice(0, 50);
  function searchFilter(
    query: Record<string, unknown>,
    looksLike: Awaited<ReturnType<ImageSearch["near"]>>,
  ) {
    return galleryFilter({
      q: one(query.q),
      near: looksLike,
      workflow: one(query.workflow),
      ...Object.fromEntries(
        ["lora", "model", "size", "aspect", "tag", "origin"].map((key) => [key, many(query[key])]),
      ),
    });
  }

  // Exact job reads avoid sorting and paging the full gallery for MCP results.
  directRoute(app, "GET", "/api/gallery/jobs/:id", (account, { params, query }) =>
    galleryJobResponse(store, account, params.id, query.settings === "1"),
  );

  app.get("/api/gallery/filters", async (req: GalleryRequest, res) => {
    const type = String(req.query.type || "");
    const found = await ownedSummary(req, "filters", type ? { type } : {}, async (rows) => {
      const models = new Set<unknown>();
      const loras = new Set<string>();
      const tagged = [];
      for await (const row of rows) {
        models.add(row.model);
        models.add(row.modelName);
        for (const lora of galleryLoraNames(row.loras)) loras.add(lora);
        if (row.tags) tagged.push({ caption: { tags: row.tags } });
      }
      return {
        models: unique([...models]),
        loras: unique([...loras]),
        tags: topCaptionTags(tagged, Infinity),
      };
    });
    res.json({
      models: found.models,
      loras: found.loras,
      sizes: gallerySizeBands.map((band) => ({
        value: band.id,
        label: band.label,
        description: band.detail,
      })),
      aspects: galleryAspects.map((aspect) => ({ value: aspect.id, label: aspect.label })),
      tags: found.tags,
    });
  });

  // Per LoRA, the newest finished image the account made with it (its picker preview) and how
  // many of its finished images enabled it (the picker's Most Used order).
  app.get("/api/loras/previews", async (req: GalleryRequest, res) => {
    const found = await ownedSummary(req, "lora-previews", { status: "done" }, async (rows) => {
      const newest: Record<string, { time: number; url: string | number }> = {};
      const uses: Record<string, number> = {};
      for await (const row of rows) {
        const time = Date.parse(row.createdAt || "") || 0;
        for (const name of galleryLoraNames(row.loras)) {
          uses[name] = (uses[name] || 0) + 1;
          if (row.thumbnailUrl && !(newest[name]?.time >= time))
            newest[name] = { time, url: row.thumbnailUrl };
        }
      }
      const previews = Object.entries(newest).map(([name, { url }]) => [name, url]);
      return { previews: Object.fromEntries(previews), uses };
    });
    res.json(found);
  });

  /** The account's open jobs with no gallery tiles yet, but for Dream's and upscales. */
  function untiledJobs(ownerId: string) {
    const open = store
      .openJobs(ownerId)
      .filter(
        (job) =>
          job.priority !== queuePriority.dream && !job.cleared && job.operation !== "upscale",
      );
    const tiled = new Set(
      galleryItems({ jobIds: open.map((job) => job.id) }).map((item) => item.jobId),
    );
    return open.filter((job) => !tiled.has(job.id));
  }

  async function readGallery(
    account: RouteAccount,
    { query }: Parameters<RouteRun>[1],
    dates: Intl.DateTimeFormat | null = null,
  ) {
    const owned = ownedQuery(account);
    if (owned) cleanupGalleryState(store, owned);
    const type = String(query.type || "");
    const limit = Number(query.limit || 0);
    const selection =
      query.select === "all" || query.select === "failed" ? query.select : undefined;
    const cursor = selection ? "" : String(query.cursor || "");
    const window = !selection && query.window === "1";
    const includeFailed = query.includeFailed !== "0";
    const unrated = query.unrated === "1";
    const unreviewed = query.unreviewed === "1";
    const reviewCount = unreviewed && query.count === "1";
    const viewed = query.viewed === "viewed" || query.viewed === "unviewed" ? query.viewed : "";
    const finished = query.finished === "1" || unrated || unreviewed || Boolean(viewed);
    const requestedSort = one(query.sort);
    const seededReview = unreviewed && seededReviewSort(requestedSort);
    const reviewSeed = seededReview ? one(query.reviewSeed) : "";
    if (seededReview && !reviewSeedPattern.test(reviewSeed))
      return { status: 400, payload: { error: "Invalid library review seed." } };
    const sort =
      seededReview || Object.hasOwn(gallerySortLabels, requestedSort) ? requestedSort : "newest";
    if ((dates || window) && (query.similar || !["newest", "oldest"].includes(sort)))
      return {
        status: 400,
        payload: { error: "Sort the gallery by date to browse its timeline." },
      };
    const looksLike = query.textOnly === "1" ? null : await near(one(query.q));
    const search = searchFilter(query, looksLike);
    const comparison = one(query.comparison);
    const compared = comparison === "compared";
    const tileMembers =
      owned && (query.tiles === "1" || compared || comparison === "standalone")
        ? comparisonMembers(owned.ownerId ?? "")
        : undefined;
    const members =
      compared || comparison === "standalone"
        ? (tileMembers ?? { items: new Set<string>(), jobs: new Set<string>() })
        : null;
    // A text search reads only rows holding every word or looking like it: the filter still decides
    // what matches.
    const words = search ? searchWords(one(query.q)) : [];
    // `since` (an ISO date) keeps items made from then on; work still generating always shows.
    const since = query.since ? Date.parse(String(query.since)) : 0;
    // `before` (an ISO date) keeps items made by then.
    const before = query.before ? Date.parse(String(query.before)) : NaN;
    // `similar` (an item id, Find Similar) ranks by likeness to that image, keeping those at least
    // as alike as `strictness` (close, similar or loose); none until it is read.
    const source = query.similar ? galleryItem(String(query.similar)) : null;
    const strictness =
      typeof query.strictness === "string" && Object.hasOwn(similarThresholds, query.strictness)
        ? (query.strictness as SimilarStrictness)
        : "similar";
    const similarTo = query.similar
      ? (source && recordBelongsToAccount(source, account) && similar(source, strictness)) ||
        (() => undefined)
      : null;
    // `chat` keeps one MCP conversation's results and `turn` one turn of it (an MCP result link).
    const scope = storedChatRecord({ conversationId: query.chat, turnId: query.turn });
    const chat = scope?.conversationId;
    const turn = scope?.turnId;
    if ((query.chat && !chat) || (query.turn && !turn))
      return { status: 400, payload: { error: "Supply a valid chat and turn." } };
    const fromChat = (item: GalleryItem) =>
      !chat || (item.chat?.conversationId === chat && (!turn || item.chat.turnId === turn));
    // Unfinished work shows only as the account chooses (Settings › Preferences › Gallery): none,
    // work in progress, or queued work too; unsaved, none. Links to chats and sets include queued work.
    const work =
      chat || query.set
        ? "queued"
        : accountPreferences(account?.userId || "").galleryWork || "none";
    const page = owned
      ? await (dates || window ? pageGalleryAsync : pageGallery)({
          rank: similarTo,
          sort,
          reviewSeed,
          reviewCount,
          type,
          limit: limit || 200,
          cursor,
          dates,
          window,
          ...(window && { beforeCursor: String(query.beforeCursor || "") }),
          selection,
          includeFailed,
          uploads: query.uploads === "1",
          query: {
            ...owned,
            // `set` keeps one MCP result set's results.
            ...(query.set ? { setId: String(query.set) } : {}),
            ...(chat && { conversationIds: [chat] }),
            ...(turn && { turnId: turn }),
            ...((query.rating === "liked" || query.rating === "disliked") && {
              rating: query.rating,
            }),
            ...(work === "none" && { notStatus: "pending" }),
            ...(finished && { status: "done" }),
            ...(members && {
              comparison: { compared, items: [...members.items], jobs: [...members.jobs] },
            }),
            ...(unrated && { unrated }),
            ...(unreviewed && { unreviewed }),
            ...(viewed && { viewed: viewed === "viewed" }),
            ...(Number.isFinite(since) && since && { since }),
            ...(Number.isFinite(before) && { before }),
            ...(words.length && { contains: words, ...(looksLike && { orKeys: looksLike.keys }) }),
          },
          // Selection and paging share the same search membership.
          filterKey: JSON.stringify([
            account?.userId ?? "",
            work,
            Object.entries(query)
              .filter(
                ([key]) =>
                  !["beforeCursor", "cursor", "limit", "select", "timeZone", "window"].includes(
                    key,
                  ),
              )
              .sort(([left], [right]) => left.localeCompare(right)),
          ]),
          filter: search || null,
        })
      : {
          items: [],
          nextCursor: "",
          hasMore: false,
          revision: galleryRevisionValue(),
          totalApprox: 0,
        };
    if (dates) return { status: 200, payload: owned ? page : { days: [] } };
    if (reviewCount || !page.items) return { status: 200, payload: page };
    // Work the queue holds has no tiles until it starts; with queued work shown, the first page
    // leads with them. Dream's stays in its own pool; an upscale has no tile.
    const retried = new Set<string>();
    const queued =
      selection === "failed" ||
      finished ||
      work !== "queued" ||
      window ||
      cursor ||
      similarTo ||
      query.uploads === "1" ||
      query.character
        ? []
        : untiledJobs(account?.userId || "")
            .reverse()
            .flatMap((job) => {
              if (job.galleryAt) retried.add(job.id);
              return makePendingItems(job.id, {
                ...job.input,
                ownerId: account?.userId || "",
                createdAt: job.createdAt,
                galleryAt: job.galleryAt,
              });
            })
            .filter(
              (item) =>
                (!type || item.type === type) &&
                recordBelongsToAccount(item, account) &&
                (!members ||
                  compared === (members.items.has(item.id) || members.jobs.has(item.jobId))) &&
                (!query.set || item.resultSet?.id === query.set) &&
                (!Number.isFinite(before) || Date.parse(item.createdAt) <= before) &&
                fromChat(item) &&
                (!search || search(item)),
            );
    // A retry keeps its failed original's place (domain/queue.ts): it joins this page in order,
    // or none until it starts when its place is on a later page.
    const leading = queued.filter((item) => sort !== "newest" || !retried.has(item.jobId));
    const items = [...page.items];
    const firstPageLimit = Math.max(1, Math.min(500, limit || 200));
    const firstPageEnd =
      selection && items.length > firstPageLimit ? items[firstPageLimit - 1] : null;
    for (const item of queued.filter((item) => sort === "newest" && retried.has(item.jobId))) {
      if (firstPageEnd && compareGalleryItems(item, firstPageEnd) >= 0) continue;
      const at = items.findIndex((listed) => compareGalleryItems(item, listed) < 0);
      if (at >= 0) items.splice(at, 0, item);
      else if (!page.hasMore) items.push(item);
    }
    return {
      status: 200,
      payload: {
        ...page,
        items: selection
          ? [...leading, ...items].map(selectionRecord)
          : resultNumbers
              .numbered([...leading, ...items])
              .map((item) =>
                query.tiles === "1"
                  ? galleryTile(
                      item,
                      Boolean(
                        tileMembers?.items.has(item.id) ||
                        (item.jobId && tileMembers?.jobs.has(item.jobId)),
                      ),
                    )
                  : listedRecord(item),
              ),
      },
    };
  }
  directRoute(app, "GET", "/api/gallery", readGallery);
  directRoute(app, "GET", "/api/gallery/collections", (account, { query }) => {
    const { type, group, sort = "newest" } = query;
    if (type !== "image" && type !== "video")
      return { status: 400, payload: { error: "Choose a media type." } };
    const ownerId = ownerIdForRequest({ studioAccount: account });
    if (group === undefined)
      return {
        status: 200,
        payload: ownedQuery(account)
          ? galleryCollectionCounts(ownerId, type)
          : { chats: 0, sets: 0 },
      };
    const offset = Number(query.offset ?? 0);
    const limit = Number(query.limit ?? 24);
    if (
      (group !== "chats" && group !== "sets") ||
      typeof sort !== "string" ||
      !Object.hasOwn(galleryCollectionSortLabels, sort) ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 24
    )
      return { status: 400, payload: { error: "Choose a collection and sort order." } };
    const since = Date.parse(one(query.since));
    const before = Date.parse(one(query.before));
    const filters = {
      ...(Number.isFinite(since) && { since }),
      ...(Number.isFinite(before) && { before }),
      ...((query.viewed === "viewed" || query.viewed === "unviewed") && {
        viewed: query.viewed === "viewed",
      }),
      ...((query.rating === "liked" || query.rating === "disliked") && { rating: query.rating }),
      ...(query.unrated === "1" && { unrated: true }),
    };
    const payload = ownedQuery(account)
      ? galleryCollections(
          ownerId,
          type,
          group,
          one(query.q).trim(),
          sort as GalleryCollectionSort,
          offset,
          limit,
          filters,
        )
      : { collections: [], nextOffset: null, total: 0 };
    return { status: 200, payload };
  });
  directRoute(app, "GET", "/api/gallery/chat-sets", (account, { query }) => {
    const scope = storedChatRecord({ conversationId: query.chat, turnId: query.turn });
    if (
      (query.type !== "image" && query.type !== "video") ||
      !scope ||
      (query.turn && !scope.turnId)
    )
      return { status: 400, payload: { error: "Supply a valid media type and chat." } };
    const ownerId = ownerIdForRequest({ studioAccount: account });
    const sets = ownedQuery(account) ? galleryChatSets(ownerId, query.type, scope) : [];
    return { status: 200, payload: { sets } };
  });
  directRoute(app, "GET", "/api/gallery/timeline", (account, request) => {
    let dates;
    try {
      dates = new Intl.DateTimeFormat("sv-SE", {
        timeZone: one(request.query.timeZone) || "UTC",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      });
    } catch {
      return { status: 400, payload: { error: "Supply a valid time zone." } };
    }
    return readGallery(account, request, dates);
  });

  // One item in full, as Details shows it: the gallery's pages leave out its prompt's thinking.
  // Like a result number, it opens any of the account's items with media, listed or not (a Dream
  // result another was made from).
  directRoute(app, "GET", "/api/gallery/items/:id", async (account, { params }) => {
    const item = galleryItem(params.id, ownedQuery(account)?.ownerId);
    if (item && recordBelongsToAccount(item, account) && (await checkGalleryMedia(item)))
      return { status: 200, payload: { item: resultNumbers.numbered([item])[0] } };
    // A failure still opens from the queue, including when its job never recorded an item.
    const ownerId = account?.userId || "";
    const jobId = params.id.replace(/-\d+$/, "");
    const job = store.job(ownerId, jobId);
    const failed =
      job?.status === "failed" &&
      (job.items.find((entry) => entry.id === params.id) ??
        (params.id === `${job.id}-0` ? failedQueueItem(job) : undefined));
    return failed
      ? { status: 200, payload: { item: failed } }
      : { status: 404, payload: { error: "That item is no longer in the gallery." } };
  });
  directRoute(app, "GET", "/api/gallery/items/:id/related", (account, { params }) => {
    const ownerId = account?.userId || "";
    const item = galleryItem(params.id, ownerId);
    if (!item || !hasGalleryMedia(item) || !recordBelongsToAccount(item, account))
      return { status: 404, payload: { error: "That item is no longer in the gallery." } };
    const set = item.resultSet?.id
      ? galleryItems({ ownerId, setId: item.resultSet.id, status: "done" }, { ordered: false })
      : [];
    const related = new Map(
      filterVisibleGallery([...set, ...galleryVersions(ownerId, item.id)], {
        disliked: item.rating === "disliked",
      }).map((candidate) => [candidate.id, candidate]),
    );
    related.set(item.id, item);
    return {
      status: 200,
      payload: { items: resultNumbers.numbered([...related.values()].map(listedRecord)) },
    };
  });

  directRoute(app, "POST", "/api/gallery/items/:id/link", (account, { params }) => {
    const ownerId = ownedQuery(account)?.ownerId;
    const item = ownerId && galleryItem(params.id, ownerId);
    return item && item.status === "done" && hasGalleryMedia(item)
      ? { status: 200, payload: { link: resultLink(ownerId, item) } }
      : { status: 404, payload: { error: "That result is unavailable." } };
  });

  /** The account's result a permanent number ("12", never "0" or "012") names, or null. */
  const resultNumber = (ownerId: string, number: string) =>
    /^[1-9]\d{0,8}$/.test(number) ? resultNumbers.find(ownerId, Number(number)) : null;

  // Viewer links name the account's permanent output number, even before its media is saved.
  directRoute(app, "GET", "/api/gallery/results/:number", (account, { params }) => {
    const ownerId = account?.userId || "";
    const found = resultNumber(ownerId, params.number);
    const saved = found ? galleryJobItems(found.jobId, ownerId) : [];
    let item = found ? saved.find((item) => (item.index ?? 0) === found.index) : undefined;
    if (item && !hasGalleryMedia(item)) item = undefined;
    else if (found && !saved.length) {
      const job = store.job(ownerId, found.jobId);
      if (job && !job.cleared && job.operation !== "upscale" && !terminalStatuses.has(job.status))
        item = makePendingItems(job.id, {
          ...job.input,
          ownerId,
          createdAt: job.createdAt,
          galleryAt: job.galleryAt,
        })[found.index];
    }
    return item && recordBelongsToAccount(item, account)
      ? { status: 200, payload: { item: resultNumbers.numbered([item])[0] } }
      : { status: 404, payload: { error: "That item is no longer in the gallery." } };
  });

  // The result an account's number names ("#12"), as chats refer to it.
  directRoute(app, "GET", "/api/results/:number", (account, { params }) => {
    const found = resultNumber(account?.userId || "", params.number);
    return found
      ? { status: 200, payload: found }
      : { status: 404, payload: { error: `There is no result #${params.number}.` } };
  });
}

/** `rated` hears which of the caller's items changed, and any issue reported, for the taste profile. */
export function registerGalleryHistoryRoutes(
  app: Express,
  { rated = () => {} }: { rated?: Rated } = {},
) {
  directRoute(app, "PATCH", "/api/gallery/items/:id/metadata", (account, { params, body }) => {
    const owned = ownedQuery(account);
    const item = owned && galleryItem(params.id, owned.ownerId);
    if (!item || item.status !== "done" || !item.url || !hasGalleryMedia(item))
      return { status: 404, payload: { error: "That result is unavailable." } };

    const { title = item.resultMetadata?.title ?? "", notes = item.resultMetadata?.notes ?? "" } =
      body ?? {};
    if (
      (body?.title === undefined && body?.notes === undefined) ||
      typeof title !== "string" ||
      title.length > resultMetadataLimits.title ||
      /[\r\n]/.test(title.trim()) ||
      typeof notes !== "string" ||
      notes.length > resultMetadataLimits.notes
    )
      return {
        status: 400,
        payload: {
          error: `Use a single-line title of up to ${resultMetadataLimits.title} characters and notes of up to ${resultMetadataLimits.notes} characters.`,
        },
      };

    const updated = setGalleryResultMetadata(item, { title: title.trim(), notes: notes.trim() });
    return { status: 200, payload: { item: resultNumbers.numbered([updated])[0] } };
  });

  directRoute(app, "POST", "/api/gallery/items/:id/viewed", (account, { params }) =>
    ownedQuery(account) &&
    setGalleryViewed(ownerIdForRequest({ studioAccount: account }), params.id)
      ? { status: 200, payload: { ok: true } }
      : { status: 404, payload: { error: "That result is unavailable." } },
  );

  directRoute(app, "POST", "/api/gallery/library-review/:id", (account, { params, body }) => {
    if (typeof body?.reviewed !== "boolean")
      return { status: 400, payload: { error: "Specify whether the item was reviewed." } };
    if (body.rating !== undefined && ![null, "liked", "disliked"].includes(body.rating))
      return { status: 400, payload: { error: "Supply a valid rating." } };
    const owner = ownedQuery(account);
    const result =
      owner && setLibraryReviewed(owner.ownerId ?? "", params.id, body.reviewed, body.rating);
    if (!result)
      return { status: 404, payload: { error: "That item is no longer available for review." } };
    if (result.ratingChange) rated({ studioAccount: account }, [result.ratingChange], "");
    return { status: 200, payload: { ok: true } };
  });

  // A selection is posted, as it may be too long for a URL, and downloads through a short-lived
  // link that only its own account can open.
  const selections = new Map<string, { ids: Set<string>; ownerId: string; expires: number }>();
  const selectionLife = 10 * 60 * 1000;
  directRoute(app, "POST", "/api/gallery/export", (account, { body }) => {
    const now = Date.now();
    for (const [token, entry] of selections) if (entry.expires < now) selections.delete(token);
    const ids = new Set<string>((Array.isArray(body?.ids) ? body.ids : []).map(String));
    if (!ids.size) return { status: 400, payload: { error: "Select something to download." } };
    const token = crypto.randomUUID();
    selections.set(token, {
      ids,
      ownerId: ownerIdForRequest({ studioAccount: account }),
      expires: now + selectionLife,
    });
    return { status: 200, payload: { href: `/api/gallery/export?selection=${token}` } };
  });
  app.get("/api/gallery/export", (req: GalleryRequest, res) => {
    let ids: Set<string> | null = null;
    if (req.query.selection) {
      const entry = selections.get(String(req.query.selection));
      if (!entry || entry.expires < Date.now() || entry.ownerId !== ownerIdForRequest(req))
        return res.status(404).json({ error: "This download has expired. Download again." });
      ids = entry.ids;
    }
    res.setHeader("Content-Type", "application/zip");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${exportFilename(ids ? "selection" : "gallery", "zip")}"`,
    );
    res.setHeader("Cache-Control", "private, no-store, max-age=0");
    sendGalleryExport(res, { req, ids });
  });

  /* -------------------------------------------- Ratings, prompts, earlier work */

  directRoute(app, "POST", "/api/gallery/favorite", (account, { body }) => {
    const requested = new Set<string>(
      (Array.isArray(body?.ids) ? body.ids : []).map(String).slice(0, 500),
    );
    const ids = galleryItems({ named: requested })
      .filter((item) => recordBelongsToAccount(item, account))
      .flatMap((item) => [item.id, item.url, galleryKey(item)]);
    // "liked" or "disliked"; anything else clears the rating. A dislike may carry the issue
    // Report Issue named.
    const rating = ["liked", "disliked"].includes(body?.rating) ? body.rating : null;
    const issue = rating === "disliked" ? String(body?.issue || "").slice(0, 300) : "";
    const changed = setGalleryRatings(ids, rating);
    rated({ studioAccount: account }, changed, issue);
    return { status: 200, payload: { ok: true, items: changed, revision: galleryRevisionValue() } };
  });
}

export function registerGalleryErrorRoutes(app: Express) {
  const errors = { status: ["failed", "cancelled"] };
  directRoute(app, "GET", "/api/gallery/errors/counts", (account) => {
    const refusal = adminRefusal(account);
    if (refusal) return refusal;
    const counts = galleryCountsByOwner(errors);
    return {
      status: 200,
      payload: {
        total: counts.reduce((sum, { count }) => sum + count, 0),
        owners: Object.fromEntries(
          counts.filter(({ owner }) => owner).map(({ owner, count }) => [owner, count]),
        ),
      },
    };
  });
  // `owner` (administrators only) clears another account's failed items, or "all" every account's.
  directRoute(app, "POST", "/api/gallery/errors/clear", (account, { body }) => {
    const owner = body?.owner;
    const refusal = owner !== undefined && adminRefusal(account);
    if (refusal) return refusal;
    const mine = (item: GalleryItem) => recordBelongsToAccount(item, account);
    const owned =
      owner === undefined
        ? mine
        : owner === "all"
          ? () => true
          : (item: GalleryItem) => item.ownerId === owner;
    const cleared = galleryItems(errors).filter(owned);
    hideGalleryItems(cleared);
    forgetGalleryItems(cleared);
    return { status: 200, payload: { ok: true, cleared: cleared.length } };
  });
}

/** Deletes the request's own items named by ID (or URL); answers with the IDs it deleted. */
function deleteRequested(req: AccountRequest, ids: unknown[], deleted: Deleted) {
  const wanted = new Set(ids.map(String));
  const removed = recordsForRequest(galleryItems({ named: wanted }), req).filter(
    (item) => wanted.has(item.id) || wanted.has(item.url),
  );
  const files = removeGalleryItems(removed);
  deleted(req, removed);
  const matched = new Set(removed.flatMap((item) => [item.id, item.url]));
  return { files, removed: [...wanted].filter((id) => matched.has(id)) };
}

/** The visible gallery items each account owns, by owner ID. */
function ownedGalleries() {
  const owned = new Map<string, GalleryItem[]>();
  for (const item of visibleGallery({}, { ordered: false })) {
    if (!item.ownerId) continue;
    if (!owned.has(item.ownerId)) owned.set(item.ownerId, []);
    owned.get(item.ownerId)!.push(item);
  }
  return owned;
}

const usageDays = 30;
// Reuse measured files between summaries. A rebuild keeps only the sizes it still needs.
let fileSizes = new Map<string, number>();
let ownersSummary:
  | { at: number; changes: number; value: Promise<Awaited<ReturnType<typeof summariseOwners>>> }
  | undefined;
async function summariseOwners(since: number) {
  type Item = Awaited<
    ReturnType<typeof galleryOwnedMedia> extends AsyncIterable<infer T> ? T : never
  >;
  const owners = new Map<string, { items: number; bytes: number; recent: Item[] }>();
  const measured = new Map<string, number>();
  async function size(url: string) {
    const cached = measured.get(url) ?? fileSizes.get(url);
    if (cached !== undefined) {
      measured.set(url, cached);
      return cached;
    }
    const media = mediaParams(url);
    const file = media && mediaPath(media.filename, media.subfolder);
    const stat = file && (await fs.promises.stat(file).catch(() => null));
    if (stat) measured.set(url, stat.size);
    return stat ? stat.size : 0;
  }
  const pending: Promise<void>[] = [];
  for await (const item of galleryOwnedMedia()) {
    let owner = owners.get(item.ownerId);
    if (!owner) {
      owner = { items: 0, bytes: 0, recent: [] };
      owners.set(item.ownerId, owner);
    }
    owner.items += 1;
    if (Date.parse(item.createdAt || "") >= since) owner.recent.push(item);
    const totals = owner;
    pending.push(
      Promise.all([size(item.url), item.upscaleUrl ? size(item.upscaleUrl) : 0]).then(
        ([original, upscale]) => {
          totals.bytes += original + upscale;
        },
      ),
    );
    if (pending.length >= 16) {
      await Promise.all(pending);
      pending.length = 0;
    }
  }
  await Promise.all(pending);
  fileSizes = measured;
  return Object.fromEntries(
    [...owners].map(([id, { items, bytes, recent }]) => {
      const { images, videos, cloudJobs, gpuMs } = galleryStats(recent);
      return [id, { items, bytes, images, videos, cloudJobs, gpuMs }];
    }),
  );
}

/** `deleted(req, items)` hears which items a person deleted from their own gallery. */
export function registerGalleryDeleteRoute(
  app: Express,
  { deleted = () => {} }: { deleted?: Deleted } = {},
) {
  // Administrators only (Settings › Users): each account's gallery size, its last 30 days' usage
  // and storage, and deleting all of one account's items through the owner's own delete path.
  directRoute(app, "GET", "/api/gallery/owners", async (account) => {
    const refusal = adminRefusal(account);
    if (refusal) return refusal;
    const now = Date.now();
    const changes = galleryChangeCount();
    if (
      !ownersSummary ||
      (ownersSummary.at !== Infinity &&
        (changes !== ownersSummary.changes || now - ownersSummary.at >= summaryMs))
    ) {
      const summary = {
        at: Infinity,
        changes,
        value: summariseOwners(now - usageDays * 86_400_000).then(
          (owners) => {
            summary.at = Date.now();
            return owners;
          },
          (error) => {
            if (ownersSummary === summary) ownersSummary = undefined;
            throw error;
          },
        ),
      };
      ownersSummary = summary;
    }
    return { status: 200, payload: { ok: true, owners: await ownersSummary.value } };
  });
  directRoute(app, "DELETE", "/api/gallery/owners/:id", (account, { params }) => {
    const refusal = adminRefusal(account);
    if (refusal) return refusal;
    const removed = ownedGalleries().get(params.id) || [];
    const files = removeGalleryItems(removed);
    ownersSummary = undefined;
    return { status: 200, payload: { ok: true, removed: removed.length, files } };
  });
  // Many items in one request: one store change and one save, however many there are.
  directRoute(app, "POST", "/api/gallery/delete", (account, { body }) => {
    const ids = Array.isArray(body?.ids) ? body.ids : [];
    return {
      status: 200,
      payload: { ok: true, ...deleteRequested({ studioAccount: account }, ids, deleted) },
    };
  });
}
