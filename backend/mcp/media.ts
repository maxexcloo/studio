// Native port of the Studio MCP media service.
import crypto from "node:crypto";

import type { MediaItem, MediaKind } from "../../frontend/src/types.ts";
import { activeLora, loraName } from "../../shared/profiles.ts";
import { accessFeatures } from "../account-policy.ts";
import type { ComparisonRecord } from "../domain/compare.ts";
import { topCaptionTags } from "../gallery/filters.ts";
import type { ModelProfile } from "../model/models.ts";
import {
  type ChatSet,
  type McpLink,
  mcpLinkKey,
  mcpOwnership,
} from "../persistence/mcp-ownership.ts";
import { runtimeDatabase, savedDocument, writeRuntimeDocument } from "../persistence/runtime.ts";
import { quotaRefusal } from "../providers/cliproxy.ts";
import {
  type JobOptions,
  aborted,
  finishTimes,
  galleryJob,
  job,
  outputIndex,
  pendingOutputs,
  runEstimate,
  settle,
} from "./job-tracking.ts";
import { createLinkClaims } from "./link-claims.ts";
import {
  catalogue,
  choices,
  choose,
  invalidateProfiles,
  itemModels,
  loraInfos,
  loraRatings,
  profileForBackend,
  profileNames,
  profileWithPrompting,
  profiles,
  runProfile,
} from "./media-catalogue.ts";
import {
  available,
  download,
  itemMedia,
  mcpOutputPath,
  previewOf,
  readOutput,
  referenceFrame,
  sheet,
  signedResult,
} from "./media-output.ts";
import {
  type ResultLinks,
  feedback,
  markdown,
  outputFeedback,
  result,
  resultsAll,
  review,
  scopeJobs,
} from "./media-replies.ts";
import {
  animate,
  finishedOutput,
  galleryUpload,
  rerun,
  retarget,
  source,
  uploadHandle,
} from "./media-reuse.ts";
import { enqueueGeneration } from "./queue-admission.ts";
import { McpReferenceUploads } from "./reference-uploads.ts";
import type { createMcpDomainRequest, resolveSignedMcpResult } from "./studio-requests.ts";

type DomainRequest = ReturnType<typeof createMcpDomainRequest>;
type Credential = NonNullable<JobOptions["credential"]>;
type SignalOptions = Pick<JobOptions, "signal">;
type PromptRecord = Record<string, unknown> & {
  chat?: string;
  turn?: string;
  kind?: string;
  set?: string;
  prompt?: string;
  resultSet?: { id?: string };
};
type OutputRef = { jobId: string; index?: number };
type SearchFilters = {
  query?: string;
  kind?: string;
  rating?: string;
  viewed?: string;
  review?: string;
  reviewSeed?: string;
  comparison?: string;
  origin?: string;
  model?: string;
  lora?: string;
  aspect?: string;
  size?: string;
  tag?: string;
  sort?: string;
  similar?: string;
  strictness?: string;
  before?: string;
  after?: string;
  viewFilters?: readonly [string, string][];
};
type SearchInput = SearchFilters & { uploads?: boolean; limit: number; cursor?: string };
type GalleryFilters = ReturnType<typeof galleryFilters> & { uploads?: string; textOnly?: string };
type SearchHit = MediaItem & { jobId: string; index: number };
type Comparison = Pick<ComparisonRecord, "id" | "vote" | "winnerItemId"> & {
  variants: { jobId: string; label: string; item?: MediaItem }[];
};
type GalleryPage = {
  items: MediaItem[];
  totalApprox?: number;
  nextCursor?: string;
};
type MediaOptions = {
  dataDir: string;
  prompting?(profile: ModelProfile): unknown;
  publicUrl: string | (() => string);
  signingKey?: string;
  resolveSignedResult?: typeof resolveSignedMcpResult;
  domainRequest?: DomainRequest;
  cloudVideoFailures?(
    since: number,
  ): { reason?: string; at: number }[] | Promise<{ reason?: string; at: number }[]>;
  cloudHeld?(): Promise<boolean>;
  profileTtl?: number;
};

const safeId = (id: string | number) => encodeURIComponent(id);
const jobUuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
/**
 * A set's items in order, each model's prompts in turn: the plan, the prompt's place and its jobs.
 * "set 3 2" names the second.
 */
export const setItems = (set: ChatSet) =>
  set.plans.flatMap((plan, planIndex) =>
    plan.prompts.map((_, index) => ({
      plan: planIndex,
      prompt: index,
      jobs: plan.jobs.filter((job) => job.prompt === index),
    })),
  );
/** An account's result number, as Studio shows it ("#123", or "123"). */
const numberPattern = /^\s*#?\s*(\d{1,9})\s*$/;
/** A conversation's own result number from before Studio's ("result 3", "r3"), which older chats still use. */
const chatNumberPattern = /^\s*(?:result|r)\s*#?\s*(\d{1,7})\s*$/i;
/** A lettered option of the conversation's latest variants ("B", "option B"). */
const letterPattern = /^\s*(?:option\s+)?([A-Z])\s*$/i;
// One output of a result by its letter, as a chat lists picks: "#12b", "result 2 c", "2c".
const outputPattern = /^\s*(result\s*|r\s*)?#?\s*(\d{1,9})\s*([a-j])\s*$/i;
// A conversation's set ("set 3"), one item of it, counting each model's prompts in turn ("set 3 2"),
// and that item's image by letter ("set 3 2c").
const setPattern =
  /^\s*set\s*#?\s*(\d{1,7})(?:\s*[:/.,-]?\s*(?:(\d{1,3})\s*([a-j])?|([a-z]{1,2})))?\s*$/i;
// Short result links: ten random base62 characters (about 59 bits), mapped server-side to an owner and output.
const shortAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
// A search summary reads at most this many results, and names the most common few of each.
const summaryItems = 5000;
const summaryTop = 12;
/** Search's arguments as /api/gallery's filters; its dates are whole UTC days. */
const galleryFilters = ({
  query,
  kind,
  rating,
  viewed,
  review,
  reviewSeed,
  comparison,
  origin,
  model,
  lora,
  aspect,
  size,
  tag,
  sort,
  similar,
  strictness,
  before,
  after,
  viewFilters,
}: SearchFilters) => ({
  q: query,
  type: kind,
  rating,
  viewed,
  unreviewed: review && "1",
  unrated: review === "unrated" && "1",
  reviewSeed,
  comparison,
  origin,
  model,
  lora,
  aspect,
  size,
  tag,
  sort,
  similar,
  strictness,
  before: before && `${before}T23:59:59.999Z`,
  since: after,
  viewFilters,
});
// A cloud provider that refused for authorisation or quota is skipped this long, so cloud video the user asks for doesn't queue doomed jobs.
const cloudPauseMilliseconds = 10 * 60 * 1000;
const mcpOwner = (key: string, user?: string, token?: string) =>
  crypto
    .createHmac("sha256", key)
    .update(user ? `forwarded:${user}` : `provider:${token}`)
    .digest("hex");

export class McpMedia {
  readonly cloudHeld: NonNullable<MediaOptions["cloudHeld"]>;
  readonly cloudVideoFailures: NonNullable<MediaOptions["cloudVideoFailures"]>;
  readonly domainRequest: DomainRequest | undefined;
  readonly publicBase: MediaOptions["publicUrl"];
  readonly resolveSignedResult: MediaOptions["resolveSignedResult"];
  readonly prompting: NonNullable<MediaOptions["prompting"]>;
  readonly dataDir: string;
  readonly key: string;
  readonly rows: ReturnType<typeof mcpOwnership>;
  readonly uploads: McpReferenceUploads;
  readonly links: ReturnType<typeof createLinkClaims>;
  readonly stopping = new AbortController();
  readonly credentials = new Map<string, Credential>();
  readonly profileRequests = new Map<string, ReturnType<typeof catalogue>>();
  readonly profileCache = new Map<
    string,
    { at: number; models: Awaited<ReturnType<typeof catalogue>> }
  >();
  readonly loraCache = new Map<
    string,
    { at: number; loras: Awaited<ReturnType<typeof loraInfos>> }
  >();
  profileTtl: number;
  profileGeneration = 0;
  cloudUnavailableUntil = 0;
  enqueuePhase = Promise.resolve();

  constructor({
    dataDir,
    // A profile's resolved prompting (profile/store.js livePrompting); tests may leave it out.
    prompting = (profile) => profile.prompting ?? null,
    publicUrl,
    signingKey,
    resolveSignedResult,
    // Studio's routes, called in process (mcp/studio-requests.ts createMcpDomainRequest).
    domainRequest,
    cloudVideoFailures = () => [],
    cloudHeld = async () => false,
    profileTtl = 60000,
  }: MediaOptions) {
    this.cloudHeld = cloudHeld;
    this.profileTtl = profileTtl;
    this.prompting = prompting;
    this.publicBase = publicUrl;
    this.resolveSignedResult = resolveSignedResult;
    this.domainRequest = domainRequest;
    this.cloudVideoFailures = cloudVideoFailures;
    // Each account owner's credential (multi-user-auth.js mcpAccount): `{ token }` or `{ internal: true }`.
    this.uploads = new McpReferenceUploads(this);
    this.dataDir = dataDir;
    /** MCP's records (persistence/mcp-ownership.ts), each change written as it happens. */
    this.rows = mcpOwnership(runtimeDatabase(dataDir));
    this.key = signingKey || (savedDocument(dataDir, "mcp-signing-key") as string);
    if (!this.key) {
      this.key = crypto.randomBytes(32).toString("base64url");
      writeRuntimeDocument(dataDir, "mcp-signing-key", this.key);
    }
    this.links = createLinkClaims(this);
  }
  get publicUrl() {
    return typeof this.publicBase === "function" ? this.publicBase() : this.publicBase;
  }
  digest(value: string) {
    return crypto.createHmac("sha256", this.key).update(value).digest("hex");
  }
  owner(user?: string, token?: string) {
    return mcpOwner(this.key, user, token);
  }
  own(owner: string, id: unknown, kind = "jobs") {
    if (
      typeof id !== "string" ||
      !(kind === "assets"
        ? this.rows.assetOwners(id).includes(owner)
        : this.rows.jobOwner(id) === owner)
    )
      throw new Error(
        `No ${kind === "jobs" ? "job" : "reference"} "${id}" was found for this account in this studio.`,
      );
  }
  /**
   * Calls Studio's `route` in process as `owner`, with its credential unless `credential` gives
   * one; answers `{ status, payload }`, or a file's `{ status, content, mime, headers }`. A refusal
   * throws with the route's own reason. A cancelled call ends its wait at once, and work that
   * watches `signal` (the prompt assistant's) stops too.
   */
  async call(
    method: string,
    route: string,
    body: unknown,
    owner = "",
    { credential, signal }: JobOptions = {},
  ) {
    if (signal?.aborted) throw aborted();
    const pending = this.domainRequest!(
      method,
      route,
      body,
      owner,
      credential || this.credentials.get(owner),
      signal,
    );
    const answer = signal
      ? await Promise.race([
          pending,
          new Promise<never>((_resolve, reject) =>
            signal.addEventListener("abort", () => reject(aborted()), { once: true }),
          ),
        ])
      : await pending;
    if (answer.status >= 200 && answer.status < 300) return answer;
    // The studio's own message names the problem (a LoRA policy, a reference, a worker that
    // doesn't answer); keep it short.
    const payload = "payload" in answer ? answer.payload : null;
    const reason =
      [400, 403, 404, 409, 422, 429, 503].includes(answer.status) &&
      payload &&
      typeof payload === "object" &&
      "error" in payload &&
      typeof payload.error === "string"
        ? payload.error.replace(/\s+/g, " ").trim().slice(0, 400)
        : "";
    const fallback =
      answer.status === 401
        ? "Studio didn't accept this chat's connection (HTTP 401). Tell the user to reconnect Studio in the chat's MCP settings."
        : answer.status >= 502
          ? `Studio is restarting or unavailable (HTTP ${answer.status}). Wait a minute and try again.`
          : `Studio refused the request (HTTP ${answer.status}).`;
    throw Object.assign(new Error(reason ? `Studio refused the request: ${reason}` : fallback), {
      status: answer.status,
    });
  }
  async callMedia(
    method: string,
    route: string,
    body: unknown,
    owner: string,
    options?: JobOptions,
  ) {
    const result = await this.call(method, route, body, owner, options);
    if (!("content" in result)) throw new Error("Studio did not return media.");
    return result;
  }
  /** A route's JSON answer, the caller's own copy. */
  async request(
    method: string,
    route: string,
    body: unknown,
    owner = "",
    options: JobOptions = {},
  ) {
    const result = await this.call(method, route, body, owner, options);
    if (!("payload" in result)) throw new Error("Studio did not return a response body.");
    return JSON.parse(JSON.stringify(result.payload));
  }
  catalogue = catalogue;
  choices = choices;
  choose = choose;
  invalidateProfiles = invalidateProfiles;
  itemModels = itemModels;
  loraInfos = loraInfos;
  profileForBackend = profileForBackend;
  profileNames = profileNames;
  profileWithPrompting = profileWithPrompting;
  profiles = profiles;
  runProfile = runProfile;
  /**
   * The account's role and effective features right now (its group's, narrowed by its own switches),
   * as /api/accounts/status reports them; every feature in single-user mode, null when unknown.
   */
  async access(owner = "", signal?: AbortSignal) {
    try {
      const status = await this.request("GET", "/api/accounts/status", undefined, owner, {
        signal,
      });
      if (status?.mode === "single-user")
        return {
          role: "administrator",
          features: Object.fromEntries(accessFeatures.map((feature) => [feature, true])),
        };
      const { role, features } = status?.account || {};
      return role ? { role, features: features || {} } : null;
    } catch {
      return null;
    }
  }
  loraRatings = loraRatings;
  /** Minutes left while the cloud video provider is known to refuse, otherwise 0. */
  cloudPause() {
    const left = this.cloudUnavailableUntil - Date.now();
    return left > 0 ? Math.ceil(left / 60000) : 0;
  }
  /**
   * A cloud refusal for authorisation or quota pauses cloud video from when it happened, so noting
   * the same failure again never extends the pause; returns whether this was one.
   */
  noteCloudRefusal(text: unknown, at = Date.now()) {
    if (!quotaRefusal.test(String(text || ""))) return false;
    this.cloudUnavailableUntil = Math.max(this.cloudUnavailableUntil, at + cloudPauseMilliseconds);
    return true;
  }
  /** Studio's recent failed cloud video jobs, so a refusal is known before another cloud job queues. */
  async checkCloudJobs() {
    for (const { reason, at } of await this.cloudVideoFailures(Date.now() - cloudPauseMilliseconds))
      this.noteCloudRefusal(reason, at);
  }
  /** The request behind an MCP job and the prompt it ran, when Studio recorded them. */
  promptRecord(jobId: string): PromptRecord | null {
    return (this.rows.prompt(jobId) as PromptRecord | undefined) ?? null;
  }
  pendingOutputs = pendingOutputs;

  queue = enqueueGeneration;

  runEstimate = runEstimate;

  finishTimes(owner: string, sets: Parameters<typeof finishTimes>[1], options?: SignalOptions) {
    return finishTimes.call(this, owner, sets, options);
  }

  /** Keeps the request behind an MCP job, for Reuse tweaks and its Studio link (studioUrl). */
  recordPrompt(jobId: string, record: PromptRecord) {
    this.rows.setPrompt(jobId, record);
  }
  galleryJob = galleryJob;

  /** Gallery search with its total and cursor. Each hit joins this scope's refs for Reuse,
   * Review and Result. Jobs held by another MCP owner are excluded. */
  async search(
    owner: string,
    scope: string,
    { uploads, limit, cursor, ...search }: SearchInput,
    { signal }: SignalOptions = {},
  ) {
    const filters = galleryFilters(search);
    if (uploads)
      return {
        uploads: true as const,
        hits: await this.uploadHits(
          owner,
          (
            await this.galleryPage(
              owner,
              { ...filters, uploads: "1", textOnly: "1" },
              200,
              "",
              signal,
            )
          ).items,
          limit,
          signal,
        ),
      };
    // Unfinished work fills a page's places without a hit, so a short page reads on, a few at most.
    const hits: (MediaItem & { jobId: string })[] = [];
    let page: GalleryPage | undefined;
    for (let read = 0; read < 3 && hits.length < limit && (!page || page.nextCursor); read++) {
      page = await this.galleryPage(
        owner,
        filters,
        limit - hits.length,
        page ? page.nextCursor : cursor,
        signal,
      );
      hits.push(
        ...page.items.filter(
          (item): item is MediaItem & { jobId: string } =>
            item.status === "done" &&
            typeof item.jobId === "string" &&
            Boolean(item.jobId) &&
            mcpOutputPath(item.url) &&
            [undefined, owner].includes(this.rows.jobOwner(item.jobId)),
        ),
      );
    }
    this.adopt(owner, scope, { jobs: [...new Set(hits.map((item) => item.jobId))] });
    this.noteNumbers(hits);
    return {
      uploads: false as const,
      hits: hits.map((item): SearchHit => ({ ...item, index: outputIndex(item) })),
      ...(Number.isFinite(page?.totalApprox) ? { total: page?.totalApprox } : {}),
      ...(page?.nextCursor ? { cursor: page.nextCursor } : {}),
    };
  }
  /**
   * One page of the account's finished gallery items that match `filters` (GET /api/gallery),
   * with a saved view's parameters (`viewFilters`) added as they are.
   */
  async galleryPage(
    owner: string,
    { viewFilters = [], ...filters }: GalleryFilters,
    limit: number,
    cursor?: string,
    signal?: AbortSignal,
  ): Promise<GalleryPage> {
    const params = new URLSearchParams({
      q: String(filters.q),
      includeFailed: "0",
      limit: String(limit),
    });
    for (const [key, value] of Object.entries({ ...filters, q: undefined, cursor }))
      if (value) params.set(key, value);
    for (const [key, value] of viewFilters) params.append(key, value);
    const page: GalleryPage = await this.request(
      "GET",
      `/api/gallery?${params}`,
      undefined,
      owner,
      { signal },
    );
    return { ...page, items: page.items || [] };
  }
  /**
   * What a search's results have in common, over all of them (at most `summaryItems`): their
   * count, and the profiles, LoRAs and caption tags most of them share.
   */
  async searchSummary(owner: string, search: SearchFilters, { signal }: SignalOptions = {}) {
    const items = [];
    let cursor = "";
    do {
      const page = await this.galleryPage(owner, galleryFilters(search), 500, cursor, signal);
      items.push(...page.items.filter((item) => item.status === "done"));
      cursor = page.nextCursor || "";
    } while (cursor && items.length < summaryItems);
    const top = (values: readonly (string | undefined)[]) => {
      const counts = new Map<string, number>();
      for (const value of values) if (value) counts.set(value, (counts.get(value) || 0) + 1);
      return [...counts]
        .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
        .slice(0, summaryTop)
        .map(([name, count]) => ({ name, count }));
    };
    const modelOf = await this.itemModels(owner);
    return {
      count: items.length,
      ...(cursor ? { more: true } : {}),
      profiles: top(items.map(modelOf)),
      loras: top(
        items.flatMap((item) =>
          (
            (item.settings?.loras as
              | { name: string; strength?: number; enabled?: boolean }[]
              | undefined) || []
          )
            .filter((entry) => entry?.name && activeLora(entry))
            .map((entry) => loraName(entry.name)),
        ),
      ),
      subjects: topCaptionTags(items, summaryTop).map(({ value, count }) => ({
        name: value,
        count,
      })),
    };
  }
  /**
   * The account's uploads among gallery `items`, each with its reference (a video's by its first
   * frame, as the composer takes it) as `assetId`, which Generate then takes. A reference another
   * MCP owner uploaded is left out.
   */
  async uploadHits(owner: string, items: MediaItem[], limit: number, signal?: AbortSignal) {
    const hits = [];
    for (const item of items) {
      if (hits.length >= limit) break;
      if (!item.uploaded || item.status !== "done" || !item.id) continue;
      const { asset }: { asset?: { id: string } } = await this.request(
        "POST",
        "/api/reference-assets/from-gallery",
        { galleryItemId: item.id, ...(item.type === "video" ? { frame: 0 } : {}) },
        owner,
        { signal },
      );
      const holders = asset?.id ? this.rows.assetOwners(asset.id) : [];
      if (!asset?.id || (holders.length && !holders.includes(owner))) continue;
      hits.push({ ...item, assetId: asset.id });
    }
    this.adopt(owner, "", { assets: hits.map((item) => item.assetId) });
    return hits;
  }
  /** Scope of a conversation's results: the owner, narrowed by the client's conversation when it sends one. */
  referenceScope(owner: string, conversation = "") {
    return this.digest(`refs\n${owner}\n${conversation}`).slice(0, 32);
  }
  /** Adds a job to this scope's results, in order; its place is never reused. */
  reference(owner: string, scope: string, jobId: string) {
    const key = scope || this.referenceScope(owner);
    return this.rows.refNumber(key, jobId) ?? this.rows.addRef(key, jobId);
  }
  /** A job's reference ("#12") and its link, returned with the submission. */
  handle(owner: string, scope: string, jobId: string) {
    this.reference(owner, scope, jobId);
    return { ref: this.refOf(jobId) || "Result", link: this.pageUrl(owner, jobId) };
  }
  /** Keeps the result numbers Studio gave an owner's items; resolve reads only owned jobs'. */
  noteNumbers(
    items: readonly (
      | { id?: string; jobId?: string; index?: number; number?: number }
      | null
      | undefined
    )[],
  ) {
    for (const item of items)
      if (
        item?.jobId &&
        item.number &&
        this.numberOf(item.jobId, outputIndex(item)) !== item.number
      )
        this.rows.setNumber(item.jobId, outputIndex(item), item.number);
  }
  /** A job output's result number, if Studio gave it. */
  numberOf(jobId: string, index = 0) {
    return this.rows.number(jobId, index);
  }
  /**
   * Gives an account's own Studio jobs and references to it here, so tools take
   * them, and adds the jobs to this scope's results in their order; anything another owner has is left.
   * @param {string} owner
   * @param {string} scope
   * @param {{jobs?: string[], assets?: string[]}} targets
   */
  adopt(
    owner: string,
    scope: string,
    { jobs = [], assets = [] }: { jobs?: string[]; assets?: string[] },
  ) {
    const rows = this.rows;
    rows.batch(() => {
      for (const id of jobs) {
        const held = rows.jobOwner(id);
        if (held !== undefined && held !== owner) continue;
        if (held === undefined) rows.setJobOwner(id, owner);
        this.reference(owner, scope, id);
      }
      for (const id of assets) rows.addAssetOwner(id, owner);
    });
  }
  /** Current comparisons of these jobs, with the exact chosen output ready for Reuse. */
  async comparisons(
    owner: string,
    jobIds: readonly string[],
    { scope = "", signal }: SignalOptions & { scope?: string } = {},
  ) {
    if (!jobIds.length) return [];
    const query = new URLSearchParams({ jobIds: [...new Set(jobIds)].join(",") });
    const { comparisons }: { comparisons: Comparison[] } = await this.request(
      "GET",
      `/api/comparisons?${query}`,
      undefined,
      owner,
      { signal },
    );
    const visible = comparisons.filter((comparison) =>
      comparison.variants.every(({ jobId }) =>
        [undefined, owner].includes(this.rows.jobOwner(jobId)),
      ),
    );
    const adopted = [
      ...new Set(visible.flatMap(({ variants }) => variants.map(({ jobId }) => jobId))),
    ].filter(
      (jobId) => this.rows.jobOwner(jobId) === undefined || !this.inScope(owner, scope, jobId),
    );
    if (adopted.length) this.adopt(owner, scope, { jobs: adopted });
    this.noteNumbers(visible.flatMap(({ variants }) => variants.map(({ item }) => item)));
    return visible.map((comparison) => {
      const variants = comparison.variants.map(({ jobId, label, item }) => ({
        job_id: jobId,
        output_index: outputIndex(item || {}),
        ref: this.refOf(jobId),
        label,
        link: this.url(owner, jobId, outputIndex(item || {})),
      }));
      const winner = comparison.vote
        ? comparison.variants.findIndex(({ jobId, item }) =>
            comparison.winnerItemId
              ? item?.id === comparison.winnerItemId
              : jobId === comparison.vote,
          )
        : -1;
      return {
        id: comparison.id,
        link: this.compareUrl(owner, comparison.id),
        variants,
        winner: winner < 0 ? null : variants[winner],
      };
    });
  }
  /**
   * The job output a value names: a result link (or its id), the conversation's "result 3" from
   * before Studio's numbers, a result number ("#12"), a letter of
   * the conversation's latest variants ("B"), else the value as a job id. `index` is set only when
   * the value named one output.
   */
  async resolve(
    owner: string,
    scope: string,
    value: string,
    { signal }: SignalOptions = {},
  ): Promise<OutputRef> {
    const inSet = this.chatSet(owner, scope, value);
    if (inSet) {
      if (!inSet.item)
        throw new Error(
          `set ${inSet.number} is a whole set: name one of it ("set ${inSet.number} 2c"), or pass the set to review, result, gallery or reuse.`,
        );
      const item = setItems(inSet.set)[inSet.item - 1];
      if (!item) throw new Error(`set ${inSet.number} has no item ${inSet.item}.`);
      if (!item.jobs.length)
        throw new Error(`set ${inSet.number} item ${inSet.item} was not queued.`);
      if (!inSet.letter) return { jobId: item.jobs[0].id };
      let at = inSet.letter.toLowerCase().charCodeAt(0) - 97;
      for (const job of item.jobs) {
        if (at < job.images) return { jobId: job.id, index: at };
        at -= job.images;
      }
      throw new Error(`set ${inSet.number} item ${inSet.item} has no image ${inSet.letter}.`);
    }
    const lettered = outputPattern.exec(String(value || ""));
    if (lettered) {
      const [, chat, number, letter] = lettered;
      const { jobId } = await this.resolve(owner, scope, `${chat ? "result " : "#"}${number}`, {
        signal,
      });
      return { jobId, index: letter.toLowerCase().charCodeAt(0) - 97 };
    }
    const short = /^(?:https?:\/\/\S+\/mcp\/results\/)?([A-Za-z0-9]{10})(?:\.jpg)?$/.exec(
      String(value || "").trim(),
    )?.[1];
    const linked = short ? this.rows.link(short) : undefined;
    if (linked?.jobId && linked.owner === owner)
      return {
        jobId: linked.jobId,
        ...(linked.index !== undefined ? { index: linked.index } : {}),
      };
    const chatNumber = Number(chatNumberPattern.exec(String(value || ""))?.[1]);
    if (chatNumber) {
      const jobId = this.rows.refJob(scope || this.referenceScope(owner), chatNumber);
      if (!jobId)
        throw new Error(
          `There is no result ${chatNumber} in this conversation. Use its #number or job_id.`,
        );
      return { jobId };
    }
    const letter = letterPattern.exec(String(value || ""))?.[1];
    if (letter) {
      const offer = this.rows.offer(scope || this.referenceScope(owner));
      const jobId = offer?.jobs[letter.toUpperCase().charCodeAt(0) - 65];
      if (!jobId)
        throw new Error(
          `There is no option ${letter.toUpperCase()} in this conversation; variants offers lettered options.`,
        );
      return { jobId, index: 0 };
    }
    const number = Number(numberPattern.exec(String(value || ""))?.[1]);
    if (!number) {
      if (jobUuid.test(value) && this.rows.jobOwner(value) === undefined) {
        const gallery = await this.galleryJob(value, owner, { signal });
        if (gallery.status === "done") this.adopt(owner, scope, { jobs: [value] });
      }
      return { jobId: value };
    }
    const known = this.rows.numbered(owner, number);
    if (known) {
      this.adopt(owner, scope, { jobs: [known.jobId] });
      return known;
    }
    let found;
    try {
      found = await this.request("GET", `/api/results/${number}`, undefined, owner, { signal });
    } catch (error) {
      if (error && typeof error === "object" && "aborted" in error && error.aborted) throw error;
      throw new Error(`There is no result #${number}. Use a number Studio showed, or a job_id.`);
    }
    if (![undefined, owner].includes(this.rows.jobOwner(found.jobId)))
      throw new Error(`There is no result #${number}.`);
    this.adopt(owner, scope, { jobs: [found.jobId] });
    this.noteNumbers([{ jobId: found.jobId, index: found.index, number }]);
    return { jobId: found.jobId, index: found.index };
  }
  /** Records a conversation's set (persistence/mcp-ownership.ts ChatSet) and answers its number. */
  addSet(owner: string, scope: string, set: ChatSet) {
    return this.rows.addSet(scope || this.referenceScope(owner), set);
  }
  /** The conversation's set a "set 3" ref names, with the item and letter it picks, else null. */
  chatSet(owner: string, scope: string, value: string) {
    const match = setPattern.exec(String(value || ""));
    if (!match) return null;
    const number = Number(match[1]);
    const set = this.rows.chatSet(scope || this.referenceScope(owner), number);
    if (!set) throw new Error(`There is no set ${number} in this conversation.`);
    if (match[4]) {
      let at =
        [...match[4].toUpperCase()].reduce((sum, char) => sum * 26 + char.charCodeAt(0) - 64, 0) -
        1;
      for (const [index, item] of setItems(set).entries()) {
        const images = item.jobs.reduce((sum, job) => sum + job.images, 0);
        if (at < images)
          return { number, set, item: index + 1, letter: String.fromCharCode(97 + at) };
        at -= images;
      }
      throw new Error(`set ${number} has no image ${match[4].toUpperCase()}.`);
    }
    return { number, set, item: Number(match[2]) || 0, letter: match[3] };
  }
  /** Every output of a whole set's ref as resolve answers one, or null for any other value. */
  setOutputs(owner: string, scope: string, value: string) {
    const found = this.chatSet(owner, scope, value);
    if (!found || found.item) return null;
    return found.set.plans.flatMap(({ jobs }) =>
      jobs.flatMap(({ id, images }) =>
        Array.from({ length: images }, (_, index) => ({ jobId: id, index })),
      ),
    );
  }
  /** Whether a value names a result by its number or option letter rather than an id. */
  namesResult(value: unknown) {
    return [numberPattern, chatNumberPattern, letterPattern, outputPattern, setPattern].some(
      (pattern) => pattern.test(String(value)),
    );
  }
  /** The gallery reference for this exact result, with an explicit frame choice for video. */
  async resultReference(
    owner: string,
    jobId: string | undefined,
    index: number,
    signal?: AbortSignal,
    frame?: number | "last",
  ) {
    const job = await this.job(owner, jobId!, 0, { signal });
    const { galleryItemId } = this.available(job, index);
    if (job.kind !== "image" && (job.kind !== "video" || frame === undefined))
      throw new Error("Only images can be reused as references.");
    if (job.kind === "image" && typeof frame === "number")
      throw new Error("Choose a video to specify frame_ms.");
    const result = await this.request(
      "POST",
      "/api/reference-assets/from-gallery",
      { galleryItemId, ...(job.kind === "video" && { frame }) },
      owner,
      { signal },
    );
    if (!result.asset?.id) throw new Error("Studio could not take this result as a reference.");
    this.adopt(owner, "", { assets: [result.asset.id] });
    return result;
  }
  /** Remembers a conversation's latest lettered options, which "A", "B"… then name. */
  offer(owner: string, scope: string, comparison: string, jobs: string[]) {
    this.rows.setOffer(scope || this.referenceScope(owner), { comparison, jobs });
  }
  /**
   * Records the user's pick among options (`found` from resolve: a letter, or a number in a
   * comparison) as the comparison's winner, which teaches taste and, for a chat's project, adds the
   * pick to its brief. Answers the comparison as Studio shows it, with `brief` where it changed.
   */
  async pick(owner: string, scope: string, found: OutputRef, signal?: AbortSignal) {
    const key = scope || this.referenceScope(owner);
    const offer = this.rows.offer(key);
    const offered = offer?.jobs.includes(found.jobId);
    const comparison = offered
      ? offer!.comparison
      : (await this.comparisons(owner, [found.jobId], { scope, signal })).find(({ variants }) =>
          variants.some(
            ({ job_id, output_index }) =>
              job_id === found.jobId && (found.index === undefined || output_index === found.index),
          ),
        )?.id;
    if (!comparison) throw new Error("That result is not among any options; nothing to pick.");
    let choice: { jobId: string } | { itemId: string } = { jobId: found.jobId };
    if (!offered && found.index !== undefined) {
      const gallery = await this.galleryJob(found.jobId, owner, { signal });
      const itemId = gallery.outputs?.[found.index]?.galleryItemId;
      if (!itemId) throw new Error("Choose a finished, available variant.");
      choice = { itemId };
    }
    return this.request(
      "PUT",
      `/api/comparisons/${safeId(comparison)}/vote`,
      { ...choice, by: "chat" },
      owner,
      { signal },
    );
  }
  /** Whether a job is among this conversation's results. */
  inScope(owner: string, scope: string, jobId: string) {
    return this.rows.refNumber(scope || this.referenceScope(owner), jobId) !== undefined;
  }
  /** The selected output's number ("#12"), defaulting to the job's first output. */
  refOf(jobId: string, index?: number) {
    const number = this.numberOf(jobId!, index);
    return number ? `#${number}` : undefined;
  }
  feedback = feedback;
  outputFeedback = outputFeedback;
  job = job;

  /** Ends every inline wait now (shutdown), so each call replies with its result links. */
  endWaits() {
    this.stopping.abort();
  }
  /** A new short link id, ten random base62 characters. */
  newLinkId() {
    let id;
    do
      id = Array.from(
        { length: 10 },
        () => shortAlphabet[crypto.randomInt(shortAlphabet.length)],
      ).join("");
    while (this.rows.link(id));
    return id;
  }
  /**
   * A short opaque link id for an output (or a job), reused for the same output.
   * Like a sealed link it is bound to this public URL, and each request rechecks ownership and availability.
   */
  shortId(owner: string, jobId: string, index?: number) {
    const audience = this.publicUrl;
    const existing = this.rows.linkId(mcpLinkKey(audience, owner, jobId, index));
    if (existing) return existing;
    const id = this.newLinkId();
    this.rows.addLink(id, {
      audience,
      owner,
      jobId,
      ...(index === undefined ? { page: true } : { index }),
    });
    return id;
  }
  /** A job or exact output on its public page. Media links retain their original bytes. */
  pageUrl(owner: string, jobId: string, index?: number) {
    const id =
      index === undefined
        ? this.shortId(owner, jobId)
        : this.groupLink(owner, jobId, `page:${index}`, { jobId, index, page: true });
    return `${this.publicUrl}/mcp/results/${id}`;
  }
  /** A saved comparison's side-by-side page. */
  compareUrl(owner: string, id: string) {
    return `${this.publicUrl}/mcp/results/${this.groupLink(owner, `compare:${id}`, "compare", { comparison: id })}`;
  }
  /** One gallery item's media, such as an upload or a saved frame, which no MCP job made. */
  itemUrl(owner: string, id: string) {
    return `${this.publicUrl}/mcp/results/${this.groupLink(owner, `item:${id}`, "item", { item: id })}`;
  }
  galleryUrl(owner: string, gallery: NonNullable<McpLink["gallery"]>) {
    return `${this.publicUrl}/mcp/results/${this.groupLink(owner, `gallery:${JSON.stringify(gallery)}`, "gallery", { gallery })}`;
  }
  /**
   * Scope links use the actor's conversation or the linked jobs' own recorded provenance.
   * @returns {import("./media-replies.ts").ResultLinks}
   */
  scopeLinks(
    owner: string,
    kind: MediaKind,
    jobIds: readonly string[],
    conversation = "",
  ): ResultLinks {
    const records = jobIds.map((id) =>
      this.rows.jobOwner(id) === owner ? this.promptRecord(id) : null,
    );
    const first = records[0];
    const shared = (key: "chat" | "turn") =>
      first?.[key] && records.every((record) => record?.[key] === first?.[key]);
    const chat = conversation || (shared("chat") ? first?.chat : "");
    const turn =
      chat && shared("chat") && first?.chat === chat && shared("turn") ? first?.turn : "";
    const set = first?.resultSet?.id;
    return {
      ...(chat
        ? { chat: this.galleryUrl(owner, { kind, chat }) }
        : { gallery: this.galleryUrl(owner, { kind }) }),
      ...(turn ? { turn: this.galleryUrl(owner, { kind, chat, turn }) } : {}),
      ...(set && records.every((entry) => entry?.resultSet?.id === set)
        ? {
            set: this.galleryUrl(owner, {
              kind,
              ...(first?.chat ? { chat: first?.chat } : {}),
              set,
            }),
          }
        : {}),
    };
  }
  /** One contact-sheet JPEG of a run's image outputs (`items` as [jobId, index] pairs), reused for the same outputs. */
  sheetUrl(owner: string, items: [string, number][]) {
    return `${this.publicUrl}/mcp/results/${this.groupLink(owner, `sheet:${JSON.stringify(items)}`, "sheet", { sheet: items })}.jpg`;
  }
  /** A short link id for several results at once (a page or a sheet), reused for the same key. */
  groupLink(owner: string, key: string, kind: string, record: Omit<McpLink, "audience" | "owner">) {
    const audience = this.publicUrl;
    let id = this.rows.linkId(mcpLinkKey(audience, owner, key, kind));
    if (!id) {
      id = this.newLinkId();
      this.rows.addLink(id, { audience, owner, ...record });
    }
    return id;
  }
  /** A finished image's chat-sized JPEG preview. */
  previewUrl(owner: string, jobId: string, index: number) {
    return `${this.publicUrl}/mcp/results/${this.shortId(owner, jobId, index)}.jpg`;
  }
  url(owner: string, jobId: string, index?: number) {
    return `${this.publicUrl}/mcp/results/${this.shortId(owner, jobId, index)}`;
  }
  available = available;
  download = download;
  animate = animate;
  finishedOutput = finishedOutput;
  galleryUpload = galleryUpload;
  rerun = rerun;
  retarget = retarget;
  source = source;
  uploadHandle = uploadHandle;

  itemMedia = itemMedia;
  previewOf = previewOf;
  readOutput = readOutput;
  referenceFrame = referenceFrame;
  sheet = sheet;
  signedResult = signedResult;

  settle = settle;

  markdown = markdown;
  result = result;
  resultsAll = resultsAll;
  review = review;
  scopeJobs = scopeJobs;

  /**
   * Where a result link's Open in Studio goes: the gallery showing the chat's results, this turn's
   * first (a conversation's All Results link shows the whole chat), with a job's own result open
   * in the viewer, or a comparison's own page. Studio's sign-in decides who sees them.
   */
  async studioUrl(claims: Omit<McpLink, "audience">) {
    if (claims.comparison) return `${this.publicUrl}/compare/${safeId(claims.comparison)}`;
    const path = (kind?: string) => (kind === "video" ? "videos" : "images");
    if (claims.gallery) {
      const { kind, chat, turn, set } = claims.gallery;
      const params = new URLSearchParams();
      if (chat) params.set("chat", chat);
      if (turn) params.set("turn", turn);
      if (set) params.set("set", set);
      return `${this.publicUrl}/${path(kind)}${params.size ? `?${params}` : ""}`;
    }
    const jobId = claims.all ? this.rows.latestRefs(claims.scope!, 1)[0]?.jobId : claims.jobId;
    const record =
      (jobId && this.rows.jobOwner(jobId) === claims.owner && this.promptRecord(jobId)) || {};
    const params = new URLSearchParams();
    if (
      record.chat &&
      (!claims.all || this.referenceScope(claims.owner, record.chat) === claims.scope)
    ) {
      params.set("chat", record.chat);
      if (record.turn) params.set("turn", record.turn);
      if (claims.all) params.set("show", "chat");
    }
    // Studio moves these parameters into the page's history state (GalleryPage cleanLocation).
    const index = claims.index ?? 0;
    const number = !claims.all && this.numberOf(jobId!, index);
    const job =
      !claims.all && jobId && (!record.kind || (claims.index !== undefined && !number))
        ? await this.job(claims.owner, jobId).catch(() => undefined)
        : undefined;
    // Fetching the job notes its result numbers, so a number missing before may be known now.
    const target =
      number ||
      (!claims.all && this.numberOf(jobId!, index)) ||
      (claims.index !== undefined && job?.outputs?.[index]?.galleryItemId);
    if (claims.index !== undefined && !target) throw new Error("Result not found.");
    return `${this.publicUrl}/${path(record.kind || job?.kind)}${target ? `/${safeId(target)}` : ""}${params.size ? `?${params}` : ""}`;
  }
  summary(job: object) {
    return Object.fromEntries(
      ["status", "kind", "progress", "error", "failure"]
        .filter((key) => key in job)
        .map((key) => [key, (job as Record<string, unknown>)[key]]),
    );
  }
}
