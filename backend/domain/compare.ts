import { randomInt, randomUUID } from "node:crypto";

import type { CharacterView } from "../../shared/characters.ts";
import {
  type ComparisonRating,
  compareVariants,
  comparisonSetTitle,
  comparisonTitle,
  letter,
} from "../../shared/compare.ts";
import { activeLora, runBackend } from "../../shared/profiles.ts";
import type { GenerationInput, QueueMedia } from "../../shared/queue.ts";
import { availableResolutions, isResolution, withResolution } from "../../shared/resolution.ts";
import type { ResultMetadata } from "../../shared/result-metadata.ts";
import { placeholderTitle } from "../../shared/titles.ts";
import { storedChatRecord, storedResultSet } from "../gallery/records.js";
import { hasReferenceImage, resolveImageMode, runProfile } from "../workflow-modes.js";
import type { DomainResponse, GenerationAccount, GenerationScope } from "./admission.ts";
import { type RouteAccount, directRoute } from "./direct-route.ts";
import { type OwnedJob, type QueueOrigin, type Store, queuePriority } from "./store.ts";

/**
 * A compare set: `compareVariants` image jobs shown side by side. `vote` is the chosen winner and,
 * with the variants' recorded inputs, the taste signal the taste profile learns from. A compare run
 * is also a result set of the same ID (`comparisonSet`), so the gallery keeps its results together.
 */
export interface ComparisonRecord {
  id: string;
  ownerId: string;
  createdAt: string;
  title?: string;
  /** The shared seed; empty when the variants were drawn with different seeds. */
  seed: string;
  jobIds: string[];
  /** Each variant's own image, where its job made several (Compare Selected); else its first. */
  itemIds?: string[];
  labels?: string[];
  vote: string | null;
  /** The exact winning image, including when several variants share one job. */
  winnerItemId?: string;
  votedAt?: string;
  /** The one thing the variants vary (variants of a result, "lighting"), which a pick proposes for the brief. */
  axis?: string;
  /** The project whose brief the pick is proposed for, where the run came from an attached chat. */
  projectId?: string;
  sourceComparisonId?: string;
}
type GalleryItem = QueueMedia & {
  jobId?: string;
  uploaded?: boolean;
  type?: string;
  status?: string;
  resultSet?: { id: string; title?: string };
  resultMetadata?: ResultMetadata;
  source?: { title?: string };
  settings?: GenerationInput;
  dream?: { state?: string; pair?: { id: string; side: number; label: string; question: string } };
};
const comparisonSubject = (item?: GalleryItem | null) =>
  item?.resultMetadata?.title ||
  [item?.title, item?.source?.title, item?.prompt].find(
    (title) => title && !placeholderTitle(title),
  );
function usefulComparisonTitle(title?: string) {
  if (!title || /^Compare\b[^:]*$/i.test(title)) return;
  if (!placeholderTitle(title.replace(/^Compare[^:]*:\s*/i, ""))) return title;
}

interface Request {
  studioAccount?: GenerationAccount;
  params: Record<string, string>;
  body?: Record<string, unknown>;
}
interface Response {
  status(code: number): Response;
  json(value: unknown): unknown;
}
type Handler = (req: Request, res: Response) => unknown;
interface Router {
  get(path: string, handler: Handler): unknown;
  post(path: string, handler: Handler): unknown;
  put(path: string, handler: Handler): unknown;
}

/** The result set a compare run's variant `index` belongs to, named by its label. */
const comparisonSet = (id: string, index: number, label: string, title: string) => ({
  id,
  title,
  index,
  variation: label,
});
const object = (value: unknown): value is GenerationInput =>
  Boolean(value && typeof value === "object" && !Array.isArray(value));
const range = `${compareVariants.min}–${compareVariants.max}`;
const sized = (list: unknown[]) =>
  list.length >= compareVariants.min && list.length <= compareVariants.max;

/** The jobs and chosen items a comparison reads from the gallery. */
type ComparisonIds = { jobIds?: string[]; itemIds?: string[]; unseenSourceId?: string };

type VariantProfile = NonNullable<Parameters<typeof availableResolutions>[0]> & {
  backend?: string;
  backendOptions?: {
    id: string;
    references: number;
    loras?: boolean;
    profile?: VariantProfile;
  }[];
  capabilities?: { seed?: boolean };
  aspectPresets?: { w: number; h: number; sizes?: Record<string, { w: number; h: number }> }[];
};

function variantResolution(input: GenerationInput, profile: VariantProfile, value: string) {
  const requested = value.trim().toUpperCase();
  const native = profile.options?.resolutions;
  if (native?.length) {
    const resolution = native.find((option) => option.toUpperCase() === requested);
    if (!resolution) throw new Error(`Choose a resolution from ${native.join(", ")}.`);
    const width = Number(input.width);
    const height = Number(input.height);
    const aspect = profile.aspectPresets?.find(({ w, h }) => w * height === h * width);
    const size = aspect?.sizes?.[resolution];
    if (!size) throw new Error("This model does not list that resolution for the source aspect.");
    return { ...input, resolution, width: size.w, height: size.h };
  }
  const choices = availableResolutions(profile, input);
  if (!isResolution(requested) || !choices.includes(requested))
    throw new Error(
      choices.length
        ? `Choose a resolution from ${choices.join(", ")}.`
        : "This model cannot change resolution for this source.",
    );
  return withResolution({ ...input, resolutionTier: requested }, profile);
}

/** Compare runs queue as one set and read back against the caller's current gallery. */
export function registerCompareRoutes(
  app: Router,
  options: {
    store: Store;
    admit(
      input: GenerationInput,
      account?: GenerationAccount,
      scope?: GenerationScope,
      origin?: QueueOrigin,
    ): Promise<DomainResponse>;
    validate(input: GenerationInput, account?: GenerationAccount): Promise<DomainResponse>;
    profile(profileId: string, account: RouteAccount): Promise<VariantProfile | undefined>;
    cancel(ownerId: string, jobId: string): Promise<unknown>;
    read(): ComparisonRecord[];
    write(records: ComparisonRecord[]): void;
    ratings(ownerId: string): Partial<Record<string, ComparisonRating>>;
    rate(ownerId: string, comparisonId: string, rating: ComparisonRating | null): void;
    /** The caller's gallery, disliked items included, or `null` when the account may not use it. */
    gallery(req: Request, ids: ComparisonIds): GalleryItem[] | null;
    pendingItems(id: string, input: GenerationInput): QueueMedia[];
    /**
     * The sides of the caller's answered Dream comparisons; with `limit`, those of at least the
     * newest that many.
     */
    dreamSides(req: Request, limit?: number): GalleryItem[];
    /** The variants' items with their result numbers. */
    numbered(items: GalleryItem[]): GalleryItem[];
    /** Hears the winning image and other finished variants, for the taste profile; must not throw. */
    voted?(ownerId: string, winner: GalleryItem, others: GalleryItem[], projectId?: string): void;
    /** The card waiting on a comparison's pick (Generate References), which a vote adds it to. */
    card?(
      ownerId: string,
      comparisonId: string,
    ): { kind: string; id: string; name: string; view?: CharacterView } | null;
    /** Adds a card's comparison's pick to its images; must not throw. */
    pickedReference?(ownerId: string, comparisonId: string, itemId: string): void;
    /**
     * Proposes an axis comparison's pick for its project's brief in Dream's Inbox, answering the
     * project, or null where nothing would change.
     */
    picked?(
      record: ComparisonRecord,
      choice: string,
      by: "chat" | "you",
    ): { projectId: string; name: string } | null;
  },
) {
  const { store } = options;
  /**
   * The variant's saved image, or a Dream pair's video (`itemId` when chosen), else a placeholder
   * from its queue record.
   */
  function variantItem(ownerId: string, items: GalleryItem[], jobId: string, itemId?: string) {
    const saved = items.find(
      (item) =>
        (jobId ? item.jobId === jobId : Boolean(itemId && item.uploaded && !item.jobId)) &&
        (!itemId || item.id === itemId) &&
        (item.type === "image" || item.type === "video") &&
        item.status !== "cancelled",
    );
    if (saved) return saved;
    const job = jobId ? store.job(ownerId, jobId) : undefined;
    if (!job || job.status === "completed") return null;
    const [pending] = options.pendingItems(job.id, {
      ...job.input,
      ownerId,
      createdAt: job.createdAt,
    });
    return {
      ...pending,
      status: job.status === "failed" || job.status === "cancelled" ? job.status : "pending",
      ...(job.status === "failed" ? { error: job.reason } : {}),
    };
  }
  const recordItem = (record: ComparisonRecord, items: GalleryItem[], index: number) =>
    variantItem(record.ownerId, items, record.jobIds[index], record.itemIds?.[index]);
  function show(
    record: ComparisonRecord,
    items: GalleryItem[],
    rating: ComparisonRating | null = null,
  ) {
    const variants = record.jobIds.map((jobId, index) => {
      const item = recordItem(record, items, index);
      return {
        jobId,
        label: record.labels?.[index] || `Variant ${letter(index)}`,
        item: item && options.numbered([item])[0],
      };
    });
    const winner = variants.find(
      (variant) =>
        variant.jobId === record.vote &&
        (!record.winnerItemId || variant.item?.id === record.winnerItemId) &&
        variant.item?.status === "done",
    );
    const shared = (key: "prompt" | "negative") =>
      new Set(variants.map((variant) => variant.item?.[key] || "")).size === 1
        ? { [key]: variants[0].item?.[key] || "" }
        : {};
    const sets = new Set(variants.map((variant) => variant.item?.resultSet?.id));
    const [set] = sets;
    const card = options.card?.(record.ownerId, record.id);
    const savedTitle = variants
      .map(({ item }) => item?.resultSet)
      .find((set) => set?.id === record.id && set.title && set.title !== comparisonSetTitle)?.title;
    const subject = variants.map(({ item }) => comparisonSubject(item)).find(Boolean);
    const title =
      card?.name ||
      usefulComparisonTitle(record.title) ||
      usefulComparisonTitle(savedTitle) ||
      comparisonTitle(subject, record.axis);
    return {
      id: record.id,
      title,
      ...(card ? { card } : {}),
      createdAt: record.createdAt,
      seed: record.seed,
      // The result set every variant belongs to, which the gallery shows together.
      ...(sets.size === 1 && set ? { set } : {}),
      ...(record.axis ? { axis: record.axis } : {}),
      ...(record.projectId ? { projectId: record.projectId } : {}),
      ...(record.sourceComparisonId ? { sourceComparisonId: record.sourceComparisonId } : {}),
      rating,
      ...shared("prompt"),
      ...shared("negative"),
      vote: winner ? record.vote : null,
      winnerItemId: winner?.item?.id ?? null,
      variants,
    };
  }
  /**
   * The Dream comparisons the owner kept a side of, named by `dream-` and the pair's ID, with the
   * one side kept as the winner.
   */
  function dreamComparisons(
    ownerId: string,
    sides: GalleryItem[],
    ratings: Partial<Record<string, ComparisonRating>>,
  ) {
    const pairs = new Map<string, GalleryItem[]>();
    for (const item of [...sides].sort((a, b) => a.dream!.pair!.side - b.dream!.pair!.side))
      pairs.set(item.dream!.pair!.id, [...(pairs.get(item.dream!.pair!.id) || []), item]);
    return [...pairs].flatMap(([pairId, items]) => {
      const kept = items.filter((item) => item.dream!.state === "kept");
      if (!kept.length) return [];
      const winner = kept.length === 1 ? kept[0] : undefined;
      const seeds = new Set(items.map((item) => String(item.settings?.seed ?? "")));
      const record: ComparisonRecord = {
        id: `dream-${pairId}`,
        ownerId,
        createdAt: String(items[0].createdAt),
        seed: seeds.size === 1 ? [...seeds][0] : "",
        jobIds: items.map((item) => String(item.jobId)),
        itemIds: items.map((item) => String(item.id)),
        labels: items.map((item) => item.dream!.pair!.label),
        vote: winner ? String(winner.jobId) : null,
        ...(winner ? { winnerItemId: String(winner.id) } : {}),
      };
      return [
        {
          ...show(record, items, ratings[record.id]),
          title: items[0].dream!.pair!.question,
          dream: { question: items[0].dream!.pair!.question },
        },
      ];
    });
  }
  function save(record: ComparisonRecord) {
    const records = options.read();
    options.write([
      record,
      ...records.filter((item) => item.ownerId === record.ownerId).slice(0, 99),
      ...records.filter((item) => item.ownerId !== record.ownerId),
    ]);
  }
  /** Records an existing set of the owner's image jobs, such as an MCP fan-out run. */
  function create(
    ownerId: string,
    jobIds: string[],
    items: GalleryItem[],
    labels?: string[],
    itemIds?: string[],
    extra: Pick<ComparisonRecord, "axis" | "projectId" | "title"> = {},
  ) {
    const seeds = new Set(
      jobIds.map((id, index) => {
        const selected = itemIds && items.find((item) => item.id === itemIds[index]);
        const settings = selected?.settings as GenerationInput | undefined;
        return String(settings?.seed ?? store.job(ownerId, id)?.input.seed ?? "");
      }),
    );
    const record: ComparisonRecord = {
      id: randomUUID(),
      ownerId,
      createdAt: new Date().toISOString(),
      seed: seeds.size === 1 ? [...seeds][0] : "",
      jobIds,
      ...(itemIds ? { itemIds } : {}),
      ...(labels ? { labels } : {}),
      vote: null,
      ...extra,
    };
    const subject = jobIds
      .map(
        (jobId, index) =>
          comparisonSubject(recordItem(record, items, index)) ||
          store.job(ownerId, jobId)?.input.prompt,
      )
      .find(Boolean);
    if (subject && !record.title) record.title = comparisonTitle(subject, record.axis);
    save(record);
    return record;
  }
  const galleryOff = {
    status: 403,
    payload: { ok: false, error: "The gallery is off for this account." },
  };
  const galleryFor = (account: RouteAccount | null | undefined, ids: ComparisonIds) =>
    options.gallery({ studioAccount: account ?? undefined, params: {} } as Request, ids);
  const idsOf = (record?: ComparisonRecord): ComparisonIds => ({
    jobIds: record?.jobIds || [],
    itemIds: record?.itemIds || [],
  });
  const labelsValid = (labels: unknown, length: number) =>
    labels === undefined ||
    (Array.isArray(labels) &&
      labels.length === length &&
      labels.every((label) => typeof label === "string" && label.trim() && label.length <= 80));

  directRoute(app, "GET", "/api/comparisons", (account, { query }) => {
    const jobs = typeof query.jobIds === "string" ? new Set(query.jobIds.split(",")) : null;
    const ownerId = account?.userId || "";
    const members = query.members === "1";
    const records = options
      .read()
      .filter(
        (record) =>
          record.ownerId === ownerId && (!jobs || record.jobIds.some((id) => jobs.has(id))),
      );
    const items = galleryFor(
      account,
      members
        ? {}
        : {
            jobIds: records.flatMap((record) => record.jobIds),
            itemIds: records.flatMap((record) => record.itemIds || []),
          },
    );
    if (!items) return galleryOff;
    // `members=1` lists only which results each comparison holds, for finding an item's comparison.
    const ratings = members ? {} : options.ratings(ownerId);
    const shown = members
      ? []
      : records
          .map((record) => show(record, items, ratings[record.id]))
          .filter(({ variants }) => variants.some(({ item }) => item));
    return {
      status: 200,
      payload: {
        comparisons: members
          ? records.map(({ id, jobIds, itemIds }) => ({
              id,
              jobIds,
              ...(itemIds ? { itemIds } : {}),
            }))
          : jobs
            ? shown
            : // The whole list also holds the kept Dream comparisons, newest first.
              [
                ...shown,
                ...dreamComparisons(
                  ownerId,
                  options.dreamSides({ studioAccount: account ?? undefined, params: {} }, 100),
                  ratings,
                ),
              ].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      },
    };
  });
  const savedComparison = (account: RouteAccount, params: Record<string, string>) => {
    const { id } = params;
    const ownerId = account?.userId || "";
    const record = options.read().find((item) => item.id === id && item.ownerId === ownerId);
    const items = galleryFor(account, idsOf(record));
    if (!items) return galleryOff;
    const ratings = options.ratings(ownerId);
    const comparison = record
      ? show(record, items, ratings[record.id])
      : id.startsWith("dream-") &&
        dreamComparisons(
          ownerId,
          options.dreamSides({ studioAccount: account ?? undefined, params }),
          ratings,
        ).find((entry) => entry.id === id);
    return comparison
      ? { status: 200, payload: comparison }
      : { status: 404, payload: { ok: false, error: "That comparison is unavailable." } };
  };
  directRoute(app, "GET", "/api/comparisons/:id", (account, { params }) =>
    savedComparison(account, params),
  );
  // MCP records its multi-model and one-thing runs through this one (with the `axis` they vary
  // and the chat's project), and Compare Selected the chosen images (`itemIds`, one per job; an
  // empty one is its job's first image, such as Recreate On's run that is still queued).
  directRoute(app, "POST", "/api/comparisons", (account, { body }) => {
    const strings = (value: unknown) =>
      Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
    const items = galleryFor(account, {
      jobIds: strings(body?.jobIds),
      itemIds: strings(body?.itemIds),
    });
    if (!items) return galleryOff;
    const { jobIds, labels, itemIds, axis, projectId, title } = body || {};
    if (
      !Array.isArray(jobIds) ||
      !sized(jobIds) ||
      jobIds.some((id) => typeof id !== "string") ||
      (!itemIds && new Set(jobIds).size !== jobIds.length) ||
      !labelsValid(labels, jobIds.length) ||
      (itemIds !== undefined &&
        (!Array.isArray(itemIds) ||
          itemIds.length !== jobIds.length ||
          itemIds.some((id) => typeof id !== "string") ||
          new Set(itemIds.filter(Boolean)).size !== itemIds.filter(Boolean).length))
    )
      return {
        status: 400,
        payload: { ok: false, error: `Choose ${range} different images.` },
      };
    if (
      (axis !== undefined && !labelsValid([axis], 1)) ||
      (title !== undefined && !labelsValid([title], 1)) ||
      (projectId !== undefined && (typeof projectId !== "string" || !projectId))
    )
      return {
        status: 400,
        payload: { ok: false, error: "Name the title, axis and project as text." },
      };
    const ownerId = account?.userId || "";
    const image = (id: string, index: number) => {
      if (!id) return Boolean(itemIds?.[index] && imported(itemIds[index]));
      const job = store.job(ownerId, id);
      return job
        ? job.input.kind !== "video" && job.operation !== "upscale"
        : items.some((item) => item.jobId === id && item.type === "image");
    };
    const imported = (id: string) =>
      items.some(
        (item) =>
          item.id === id &&
          item.uploaded &&
          !item.jobId &&
          item.type === "image" &&
          item.status === "done" &&
          Boolean(item.url),
      );
    const chosen = (id: string, index: number) =>
      !id ||
      (jobIds[index]
        ? items.some(
            (item) => item.id === id && item.jobId === jobIds[index] && item.type === "image",
          )
        : imported(id));
    if (!jobIds.every(image) || (itemIds && !itemIds.every(chosen)))
      return { status: 404, payload: { ok: false, error: "A comparison image is unavailable." } };
    const record = create(ownerId, jobIds, items, labels as string[] | undefined, itemIds, {
      ...(axis ? { axis: String(axis).trim() } : {}),
      ...(projectId ? { projectId } : {}),
      ...(title ? { title: comparisonTitle(title, axis) } : {}),
    });
    return { status: 201, payload: show(record, items) };
  });
  directRoute(app, "POST", "/api/comparisons/recreate", async (account, { body }) => {
    const { itemId, input, labels } = body || {};
    const items = galleryFor(account, { itemIds: typeof itemId === "string" ? [itemId] : [] });
    if (!items) return galleryOff;
    const source = items.find(
      (item) => item.id === itemId && item.type === "image" && item.status === "done",
    );
    if (!source?.jobId)
      return { status: 404, payload: { ok: false, error: "That image is unavailable." } };
    if (!object(input) || !labelsValid(labels, 2))
      return {
        status: 400,
        payload: { ok: false, error: "Choose a model and name the comparison sides." },
      };
    const ownerId = account?.userId || "";
    const sourceJob = store.job(ownerId, source.jobId);
    const clientId = input.clientJobId;
    const jobId =
      typeof clientId === "string" && /^[\w-]{1,80}$/.test(clientId) ? clientId : randomUUID();
    if (
      jobId === clientId &&
      (store.job(ownerId, jobId) ||
        options.read().some((entry) => entry.ownerId === ownerId && entry.jobIds.includes(jobId)))
    )
      return {
        status: 409,
        payload: { ok: false, error: "This recreation was already submitted." },
      };
    const sessionId = sourceJob?.sessionId || store.createSession(ownerId).id;
    // Persist the comparison first, so a write failure cannot leave a paid generation without its comparison.
    const record: ComparisonRecord = {
      id: randomUUID(),
      ownerId,
      createdAt: new Date().toISOString(),
      seed: String(input.seed ?? ""),
      jobIds: [source.jobId, jobId],
      itemIds: [itemId, ""],
      labels,
      vote: null,
    };
    save(record);
    let result;
    try {
      result = await options.admit(
        { ...input, kind: "image", count: 1, clientJobId: jobId } as GenerationInput,
        account ?? undefined,
        { sessionId, operation: "image", parentJobId: sourceJob?.id, parentItemId: itemId },
        account?.credential === "mcp-token" ? { priority: queuePriority.mcp } : undefined,
      );
    } finally {
      if (!store.job(ownerId, jobId))
        options.write(options.read().filter(({ id }) => id !== record.id));
    }
    return result.status >= 400 ? result : { status: 201, payload: show(record, items) };
  });
  // The variants run as one queue set, sharing the first numeric seed (else a random one) unless
  // they carry their own, as a comparison of seeds does; a refused variant cancels the rest.
  async function run(
    account: RouteAccount,
    items: GalleryItem[],
    body: Record<string, any>,
    exactReferences = false,
    repeat?: { id: string; sources: { job: OwnedJob; item: GalleryItem; choice: string }[] },
  ): Promise<DomainResponse> {
    const { variants, sessionId, parentJobId, parentItemId, axis, projectId, preview } = body || {};
    if (
      !Array.isArray(variants) ||
      !sized(variants) ||
      variants.some((variant) => !object(variant?.input) || variant.input.kind === "video") ||
      !labelsValid(
        variants.map((variant) => variant.label),
        variants.length,
      )
    )
      return {
        status: 400,
        payload: {
          ok: false,
          error: `Choose ${range} image variants, each with a label and settings.`,
        },
      };
    if (
      (axis !== undefined && !labelsValid([axis], 1)) ||
      (projectId !== undefined && (typeof projectId !== "string" || !projectId))
    )
      return { status: 400, payload: { ok: false, error: "Name the axis and project as text." } };
    const sourceComparisonId = repeat?.id ?? body.sourceComparisonId;
    if (
      !repeat &&
      sourceComparisonId !== undefined &&
      (typeof sourceComparisonId !== "string" ||
        savedComparison(account, { id: sourceComparisonId }).status !== 200)
    )
      return { status: 404, payload: { ok: false, error: "Source comparison not found." } };
    const ownerId = account?.userId || "";
    if (
      sessionId !== undefined &&
      (typeof sessionId !== "string" || !store.session(ownerId, sessionId))
    )
      return { status: 404, payload: { ok: false, error: "Session not found." } };
    if (
      parentJobId !== undefined &&
      (typeof parentJobId !== "string" ||
        !store.job(ownerId, parentJobId) ||
        store.job(ownerId, parentJobId)?.sessionId !== sessionId)
    )
      return { status: 404, payload: { ok: false, error: "Source generation not found." } };
    if (
      parentItemId !== undefined &&
      (typeof parentItemId !== "string" || !items.some((item) => item.id === parentItemId))
    )
      return { status: 404, payload: { ok: false, error: "Source image not found." } };
    const own = variants.map((variant) => {
      if (variant.seedless) return undefined;
      const requested = String(variant.input.seed ?? "");
      return /^\d+$/.test(requested) ? requested : undefined;
    });
    const shared = own.find(Boolean) ?? (preview === true ? "" : String(randomInt(2 ** 32)));
    const seeds = own.map((seed, index) => (variants[index].seedless ? "" : (seed ?? shared)));
    if (preview === true) {
      const planned = [];
      for (const [index, variant] of variants.entries()) {
        const input: GenerationInput = {
          ...variant.input,
          kind: "image",
          seed: seeds[index],
          count: 1,
        };
        const checked = await options.validate(input, account ?? undefined);
        if (checked.status >= 400) return checked;
        const loras = checked.payload.loras ?? input.loras;
        const source = repeat?.sources[index];
        planned.push({
          label: String(variant.label).trim(),
          prompt: input.prompt,
          profileId: input.profileId,
          ...(source ? { sourceItemId: source.item.id, sourceChoice: source.choice } : {}),
          ...(exactReferences && Array.isArray(input.referenceAssets)
            ? { referenceAssets: input.referenceAssets }
            : {}),
          ...(input.profileBackend ? { profileBackend: input.profileBackend } : {}),
          ...(input.seed ? { seed: input.seed } : {}),
          ...(Number(input.width) > 0 && Number(input.height) > 0
            ? { width: Number(input.width), height: Number(input.height) }
            : {}),
          ...(input.resolution || input.resolutionTier
            ? { resolution: input.resolution || input.resolutionTier }
            : {}),
          loras: Array.isArray(loras)
            ? loras.filter(activeLora).map(({ name, strength }) => ({ name, strength }))
            : [],
        });
      }
      return { status: 200, payload: { preview: true, axis, variants: planned } };
    }
    const id = randomUUID();
    const source = repeat?.sources[0]?.item ?? items.find(({ id }) => id === parentItemId);
    const setTitle = comparisonTitle(
      comparisonSubject(source) || variants[0]?.input?.prompt,
      typeof axis === "string" ? axis : undefined,
    );
    const session =
      repeat?.sources[0]?.job.sessionId ||
      (sessionId as string | undefined) ||
      store.createSession(ownerId).id;
    const jobIds: string[] = [];
    for (const [index, variant] of variants.entries()) {
      const { clientJobId: _clientJobId, ...input } = variant.input as GenerationInput;
      const parent = repeat?.sources[index];
      const context = parent && storedResultSet(input.resultSet)?.context;
      const resultSet = {
        ...comparisonSet(id, index, String(variant.label).trim(), setTitle),
        ...(context ? { context } : {}),
      };
      const result = await options.admit(
        { ...input, kind: "image", seed: seeds[index], count: 1, resultSet },
        account ?? undefined,
        {
          sessionId: parent?.job.sessionId ?? session,
          operation: "image",
          parentJobId: parent?.job.id ?? (parentJobId as string | undefined),
          parentItemId: parent?.item.id ?? (parentItemId as string | undefined),
        },
        {
          queueSet: id,
          ...(exactReferences ? { exactReferences: true } : {}),
          ...(account?.credential === "mcp-token" ? { priority: queuePriority.mcp } : {}),
        },
      );
      if (result.status >= 400) {
        await Promise.all(
          jobIds.map((jobId) => options.cancel(ownerId, jobId).catch(() => undefined)),
        );
        return { status: result.status, payload: result.payload };
      }
      jobIds.push(String(result.payload.jobId));
    }
    const record: ComparisonRecord = {
      id,
      ownerId,
      createdAt: new Date().toISOString(),
      title: setTitle,
      seed: new Set(seeds).size === 1 ? seeds[0] : "",
      jobIds,
      labels: variants.map((variant) => String(variant.label).trim()),
      vote: null,
      ...(axis ? { axis: String(axis).trim() } : {}),
      ...(projectId ? { projectId } : {}),
      ...(sourceComparisonId ? { sourceComparisonId } : {}),
    };
    save(record);
    return { status: 201, payload: { ...show(record, items), sessionId: session } };
  }
  /** Queues a comparison as `/api/comparisons/run` does, for other routes such as Generate References. */
  async function queue(account: RouteAccount, body: Record<string, any>, exactReferences = false) {
    const source = body?.parentItemId;
    const items = galleryFor(
      account,
      typeof source === "string" ? { itemIds: [source], unseenSourceId: source } : {},
    );
    return items ? run(account, items, body || {}, exactReferences) : galleryOff;
  }
  directRoute(app, "POST", "/api/comparisons/run", (account, { body }) => queue(account, body));
  directRoute(app, "POST", "/api/comparisons/:id/again", async (account, { params, body }) => {
    const answer = savedComparison(account, params);
    if (!("variants" in answer.payload)) return answer;
    const { axis, projectId, variants, winnerItemId } = answer.payload;
    const ready = variants
      .map((variant, index) => ({ ...variant, choice: letter(index) }))
      .filter(({ item }) => item?.status === "done");
    if (!sized(ready) || variants.some(({ item }) => item?.type === "video"))
      return {
        status: 400,
        payload: { error: `Choose a comparison with ${range} finished images.` },
      };
    let selected = ready;
    if (body?.choices !== undefined) {
      const choices =
        typeof body.choices === "string" && /^[A-Za-z]+$/.test(body.choices)
          ? body.choices.toUpperCase()
          : "";
      const letters = new Set(choices);
      selected = ready.filter(({ choice }) => letters.has(choice));
      if (!sized(selected) || selected.length !== choices.length)
        return {
          status: 400,
          payload: { error: "Choose distinct letters of at least two finished variants." },
        };
    }
    selected.sort(
      (a, b) => Number(b.item?.id === winnerItemId) - Number(a.item?.id === winnerItemId),
    );
    const ownerId = account?.userId || "";
    const sources: { item: GalleryItem; job: OwnedJob; choice: string }[] = [];
    const chat = storedChatRecord(body?.chat);
    const reruns = [];
    for (const [index, { item, label, choice: sourceChoice }] of selected.entries()) {
      const job = item?.jobId && store.job(ownerId, item.jobId);
      if (!item || !job || !job.input.profileId || job.operation === "upscale")
        return {
          status: 400,
          payload: { error: `The saved recipe for "${label}" is unavailable.` },
        };
      const {
        writing: _writing,
        dream: _dream,
        chat: _chat,
        galleryAt: _galleryAt,
        ...input
      } = job.input;
      const settings = item.settings ?? {};
      const choice = letter(index);
      sources.push({ job, item, choice: sourceChoice });
      reruns.push({
        label: label
          .replace(/^Variant [A-Z]$/, `Variant ${choice}`)
          .replace(/^[A-Z] · /, `${choice} · `),
        input: {
          ...input,
          ...(chat ? { chat } : {}),
          prompt: settings.typedPrompt ?? (input.prompt || item.prompt),
          negative: item.negative ?? input.negative,
          profileId: settings.profileId || input.profileId,
          profileBackend: settings.profileBackend ?? input.profileBackend,
          seed: settings.seed ?? input.seed,
          loras: settings.loras ?? input.loras,
          referenceAssets: settings.referenceAssets ?? input.referenceAssets,
        },
      });
    }
    const repeated = await run(
      account,
      sources.map(({ item }) => item),
      { variants: reruns, axis, projectId, preview: body?.preview === true },
      true,
      { id: params.id, sources },
    );
    if (repeated.status < 400) repeated.payload.skipped = variants.length - ready.length;
    return repeated;
  });
  // Variants start from the finished image's recipe and run as its versions.
  directRoute(app, "POST", "/api/comparisons/variants", async (account, { body }) => {
    const items = galleryFor(account, {
      itemIds: typeof body?.itemId === "string" ? [body.itemId] : [],
    });
    if (!items) return galleryOff;
    const { itemId, axis, projectId, variants, preview } = body || {};
    const chat = storedChatRecord(body?.chat);
    const ownerId = account?.userId || "";
    const source = items.find(
      (item) => item.id === itemId && item.type === "image" && item.status === "done",
    );
    const job = source?.jobId ? store.job(ownerId, source.jobId) : undefined;
    if (!source || !job || job.input.kind === "video")
      return { status: 404, payload: { ok: false, error: "That image is unavailable." } };
    if (
      !Array.isArray(variants) ||
      !sized(variants) ||
      variants.some(
        (variant) =>
          !object(variant) ||
          (variant.seed !== undefined &&
            (typeof variant.seed !== "number" ||
              !Number.isSafeInteger(variant.seed) ||
              variant.seed < 0)) ||
          (variant.resolution !== undefined &&
            (typeof variant.resolution !== "string" || !variant.resolution.trim())) ||
          (variant.prompt === undefined && !String(variant.label || "").trim()) ||
          (variant.prompt !== undefined &&
            (typeof variant.prompt !== "string" || !variant.prompt.trim())) ||
          (variant.loras !== undefined &&
            (!Array.isArray(variant.loras) ||
              variant.loras.some(
                (lora) =>
                  typeof lora?.name !== "string" ||
                  !lora.name.trim() ||
                  !Number.isFinite(lora.strength),
              ))),
      )
    )
      return {
        status: 400,
        payload: {
          ok: false,
          error: "Check each variant's label, prompt, seed, resolution and LoRA stack.",
        },
      };
    const {
      clientJobId: _id,
      writing: _writing,
      assistant: _assistant,
      chat: _chat,
      resultSet: _set,
      resolutionTier,
      ...input
    } = job.input;
    const settings = source.settings ?? {};
    const width = Number(source.width) || Number(settings.width);
    const height = Number(source.height) || Number(settings.height);
    const profileId = settings.profileId || input.profileId;
    const references = settings.referenceAssets ?? input.referenceAssets;
    const savedLoras = settings.loras ?? input.loras;
    const base = {
      ...input,
      ...(width && height ? { width, height } : { resolutionTier }),
      ...(chat ? { chat } : {}),
      prompt: settings.typedPrompt || input.prompt || source.prompt,
      negative: source.negative ?? input.negative,
      profileId,
      profileBackend: settings.profileBackend ?? input.profileBackend,
      resolution: settings.resolution ?? input.resolution,
      referenceAssets: references,
    };
    const controlled = variants.some(({ seed, resolution }) => seed !== undefined || resolution);
    const listed = controlled && (await options.profile(String(profileId || ""), account));
    if (controlled && !listed)
      return {
        status: 400,
        payload: { ok: false, error: "The source image's model is unavailable." },
      };
    const derived = [];
    for (const [index, variant] of variants.entries()) {
      const label = [letter(index), String(variant.label || "").trim()].filter(Boolean).join(" · ");
      let next: GenerationInput = {
        ...base,
        prompt: variant.prompt?.trim() ?? base.prompt,
        loras: (variant.loras ?? (Array.isArray(savedLoras) ? savedLoras : [])).filter(activeLora),
        seed: variant.seed ?? settings.seed ?? input.seed,
      };
      let seedless = false;
      if (listed) {
        const backend = listed.backend
          ? runBackend(
              listed.backendOptions ?? [],
              listed.backend,
              next.profileBackend,
              hasReferenceImage(next),
              Array.isArray(next.loras) && next.loras.length > 0,
            )
          : undefined;
        const profile: VariantProfile = runProfile(listed, backend);
        const mode: VariantProfile = { ...profile, ...resolveImageMode(profile, next) };
        seedless = !mode.capabilities?.seed;
        try {
          if (variant.seed !== undefined && seedless)
            throw new Error("The source image's model does not support choosing a seed.");
          if (variant.resolution) next = variantResolution(next, mode, variant.resolution);
        } catch (error) {
          return {
            status: 400,
            payload: { ok: false, error: `${label}: ${(error as Error).message}` },
          };
        }
      }
      derived.push({ label, input: next, seedless });
    }
    return run(
      account,
      items,
      {
        variants: derived,
        sessionId: job.sessionId,
        parentJobId: job.id,
        parentItemId: source.id,
        axis,
        projectId,
        preview,
      },
      true,
    );
  });
  directRoute(app, "PUT", "/api/comparisons/:id/rating", (account, { params, body }) => {
    if (!galleryFor(account, {})) return galleryOff;
    const ownerId = account?.userId || "";
    const { id } = params;
    const { rating } = body || {};
    if (rating !== null && rating !== "liked" && rating !== "disliked")
      return {
        status: 400,
        payload: { ok: false, error: "Choose Like, Dislike or clear the rating." },
      };
    const found =
      options.read().some((record) => record.id === id && record.ownerId === ownerId) ||
      (id.startsWith("dream-") &&
        options
          .dreamSides({ studioAccount: account ?? undefined, params })
          .some(({ dream }) => dream?.state === "kept" && id === `dream-${dream.pair?.id}`));
    if (!found)
      return { status: 404, payload: { ok: false, error: "That comparison is unavailable." } };
    options.rate(ownerId, id, rating);
    return { status: 200, payload: { id, rating } };
  });
  directRoute(app, "PUT", "/api/comparisons/:id/vote", (account, { params, body }) => {
    const records = options.read();
    const record = records.find(
      (item) => item.id === params.id && item.ownerId === (account?.userId || ""),
    );
    const items = galleryFor(account, idsOf(record));
    if (!items) return galleryOff;
    if (!record)
      return { status: 404, payload: { ok: false, error: "That comparison is unavailable." } };
    const { itemId, jobId, by } = body || {};
    const clear = itemId === null || (itemId === undefined && jobId === null);
    const variants = record.jobIds.map((_, index) => recordItem(record, items, index));
    const winner = clear
      ? undefined
      : variants.find((item) =>
          itemId !== undefined ? item?.id === itemId : item?.jobId === jobId,
        );
    if (!clear && (!winner || winner.status !== "done"))
      return {
        status: 400,
        payload: { ok: false, error: "Choose a finished, available variant." },
      };
    record.vote = winner ? (winner.jobId ?? "") : null;
    if (winner) record.winnerItemId = winner.id;
    else delete record.winnerItemId;
    record.votedAt = new Date().toISOString();
    options.write(records);
    let proposal = null;
    if (winner) {
      const others = variants.filter((item): item is GalleryItem =>
        Boolean(item && item.id !== winner.id && item.status === "done"),
      );
      options.voted?.(record.ownerId, winner, others, record.projectId);
      options.pickedReference?.(record.ownerId, record.id, String(winner.id));
      // The letter variants of a result lead with stays out of the brief.
      const label = record.labels?.[variants.indexOf(winner)]?.replace(/^[A-Z] · /, "");
      if (record.axis && record.projectId && label)
        proposal = options.picked?.(record, label, by === "chat" ? "chat" : "you") ?? null;
    }
    return {
      status: 200,
      payload: {
        ...show(record, items, options.ratings(record.ownerId)[record.id]),
        ...(proposal ? { proposal } : {}),
      },
    };
  });
  return { queue };
}
