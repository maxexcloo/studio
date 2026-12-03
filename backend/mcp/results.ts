// MCP's tools for finished and running work: status, results, search, handover, review, cancel and uploads.
import { randomUUID } from "node:crypto";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import type { MediaItem } from "../../frontend/src/types.ts";
import { type SavedGalleryView, appendGalleryFilters } from "../../shared/gallery-filters.ts";
import { galleryOrigins } from "../../shared/gallery-origin.ts";
import {
  galleryCollectionSortLabels,
  galleryReviewSortLabels,
  gallerySortLabels,
  seededReviewSort,
} from "../../shared/gallery-sort.ts";
import type { QueueJob } from "../../shared/queue.ts";
import { similarThresholds } from "../domain/image-search.ts";
import { clip, maxJobsPerCall, maxSplitJobs } from "./controls.js";
import { mcpOutputPath } from "./media-output.ts";
import { comparisonContext, mcpJson, readyIn } from "./media-replies.ts";
import type { McpMedia } from "./media.js";
import {
  maxUploadBase64,
  maxUploadMegabytes,
  uploadLinkMinutes,
  uploadResultPrefix,
} from "./reference-uploads.js";

type ResolvedOutput = { jobId: string; index?: number };
type OutputTarget = Required<ResolvedOutput>;
type ReviewEntry = { label: string } & (
  | { target: OutputTarget }
  | { value: string; index: number }
);
type ReviewGroup = { label: string; targets?: OutputTarget[]; error?: string };
type ResultToolOptions = {
  tool<S extends z.ZodRawShape>(
    server: McpServer,
    name: string,
    title: string,
    description: string,
    input: S,
    action: (
      args: z.output<z.ZodObject<S>>,
      signal: AbortSignal,
    ) => Promise<{ content: unknown[] }>,
    annotations?: ToolAnnotations,
  ): unknown;
  server: McpServer;
  media: McpMedia;
  actor: { owner: string; refs: string; conversation?: string };
  resolveOutput: (value: string, signal: AbortSignal) => Promise<ResolvedOutput>;
  reviewWaitSeconds: number;
};
type JobStatus = Partial<Pick<QueueJob, "outputs" | "progress">> & {
  ahead?: number;
  done?: boolean;
  prompt?: string;
  status: string;
};
type ScopedJob = { jobId: string; ref: string; job: JobStatus };
type SearchOptions = {
  viewFilters?: [string, string][];
  similar?: string;
  strictness?: string;
};
type SearchHit = MediaItem & { assetId?: string; jobId: string; index: number };
type Counted = { name: string; count: number };
type Collection = { id: string; title: string; subject?: string; count: number };
type ComparisonWinner = { link: string; winner?: { job_id: string; output_index: number } };

// The status and result tools wait briefly at most: a chat waiting on a tool blocks its turn.
const wait = z.number().int().min(0).max(20).default(0);
// A YYYY-MM-DD date, without z.iso.date's long pattern in the schema every chat step resends.
const date = z
  .string()
  .regex(/^\d{4}-\d\d-\d\d$/)
  .refine((value) => {
    const day = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(day.getTime()) && day.toISOString().startsWith(`${value}T`);
  }, "Use a valid calendar date");
const job = {
  job_id: z.string().min(1).max(200).describe("#ref or ID."),
};
export const output = { ...job, output_index: z.number().int().min(0).max(999).default(0) };

// The prompt a result ran, as the chat shows it; status and reuse replies give the full text.
export const shortPrompt = (prompt: unknown, max = 200) =>
  clip(prompt, max).replace(/[\\`*_[\]<>#|]/g, "\\$&");

export function registerResultTools({
  tool,
  server,
  media,
  actor,
  resolveOutput,
  reviewWaitSeconds,
}: ResultToolOptions) {
  const { owner, refs, conversation } = actor;
  const resolve = async (value: string, signal: AbortSignal) =>
    (await resolveOutput(value, signal)).jobId;
  /** A value's job output: the output its number names, else `index`. */
  const target = async (value: string, index: number, signal: AbortSignal) => {
    const found = await resolveOutput(value, signal);
    return { jobId: found.jobId, index: index || found.index || 0 };
  };
  tool(
    server,
    "status",
    "check status",
    "Check job and outputs.",
    { ...job, wait_seconds: wait },
    async ({ job_id, wait_seconds }, signal) => {
      if (media.uploadHandle(owner, job_id))
        throw new Error(
          "This gallery upload has no job status. For an image, pass it to generate in reference_asset_ids or to search in similar.",
        );
      const { jobId: id, index } = await resolveOutput(job_id, signal);
      const status = await media.job(owner, id, wait_seconds, { signal });
      const ref = media.refOf(id, index);
      const comparisons = await media.comparisons(owner, [id], { scope: refs, signal });
      const prompt = media.promptRecord(id)?.prompt || status.prompt;
      return mcpJson({
        job_id: id,
        ...(ref ? { ref } : {}),
        link: media.pageUrl(owner, id, index),
        ...media.summary(status),
        ...(prompt ? { prompt } : {}),
        ...(comparisons.length ? { comparisons } : {}),
        outputs: (status.outputs || []).flatMap((item, index) =>
          mcpOutputPath(item.url)
            ? [
                {
                  ...media.outputFeedback(id, index, item),
                  url: media.url(owner, id, index),
                  link: media.pageUrl(owner, id, index),
                },
              ]
            : [],
        ),
      });
    },
    { readOnlyHint: true },
  );
  tool(
    server,
    "result",
    "show result",
    "Show only when the user asks. Link running jobs. Never poll.",
    {
      job_id: z.string().min(1).max(200),
      wait_seconds: wait,
    },
    async ({ job_id, wait_seconds }, signal) => {
      if (/^\s*all\s*$/i.test(job_id))
        return media.resultsAll(owner, refs, { signal, conversation });
      const set = media.setOutputs(owner, refs, job_id);
      if (set)
        return media.resultsAll(owner, refs, {
          signal,
          jobIds: [...new Set(set.map(({ jobId }: ResolvedOutput) => jobId))],
        });
      const { jobId, index } = await resolveOutput(job_id, signal);
      return media.result(owner, jobId, wait_seconds, {
        index,
        scope: refs,
        signal,
      });
    },
    { readOnlyHint: true },
  );
  tool(
    server,
    "search",
    "search gallery",
    "Search results, Gallery Review, chats, sets or uploads.",
    {
      query: z.string().trim().max(200).default(""),
      group: z.enum(["chats", "sets"]).optional(),
      sort: z
        .enum(
          Object.keys({
            ...galleryCollectionSortLabels,
            ...gallerySortLabels,
            ...galleryReviewSortLabels,
          }),
        )
        .optional(),
      kind: z.enum(["image", "video"]).optional(),
      liked: z.boolean().default(false),
      disliked: z.boolean().default(false),
      viewed: z.enum(["viewed", "unviewed", "all"]).optional(),
      review: z.enum(["all", "unrated"]).optional(),
      review_seed: z.string().max(64).optional(),
      comparison: z.enum(["compared", "standalone"]).optional(),
      origin: z.enum(galleryOrigins.map(({ value }) => value)).optional(),
      model: z.string().trim().max(200).optional(),
      lora: z.string().trim().max(200).optional(),
      aspect: z.enum(["landscape", "portrait", "square"]).optional(),
      size: z.string().trim().max(200).optional(),
      tag: z.string().trim().max(200).optional(),
      uploads: z.boolean().default(false),
      summary: z.boolean().default(false),
      limit: z.number().int().min(1).max(24).default(8),
      before: date.optional(),
      after: date.optional(),
      cursor: z.string().trim().optional(),
      similar: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .optional()
        .describe("Image ref or upload share link."),
      strictness: z.enum(Object.keys(similarThresholds)).optional(),
      view: z.string().trim().max(80).optional().describe("Saved view name."),
    },
    async (
      {
        liked,
        disliked,
        summary,
        group,
        sort,
        review,
        review_seed,
        viewed,
        similar,
        strictness,
        view: viewName,
        ...input
      },
      signal,
    ) => {
      const args: typeof input & SearchOptions = input;
      if (liked && disliked) throw new Error("Pass liked or disliked, not both.");
      // A saved view brings its search, sort and filters; other arguments narrow it further.
      if (viewName) {
        if (group || review || similar)
          throw new Error("view lists individual results. Omit group, review and similar.");
        const { preferences } = await media.request("GET", "/api/preferences", undefined, owner, {
          signal,
        });
        const views: SavedGalleryView[] = preferences.galleryViews || [];
        const saved = views.find((entry) => entry.name.toLowerCase() === viewName.toLowerCase());
        if (!saved)
          throw new Error(
            `No saved view is named ${viewName}. Saved views: ${views.map((entry) => entry.name).join(", ") || "none"}.`,
          );
        args.query ||= saved.search;
        sort ??= summary || saved.filters.uploads ? undefined : saved.sort;
        args.uploads ||= Boolean(saved.filters.uploads);
        args.viewFilters = [
          ...appendGalleryFilters(new URLSearchParams(), saved.filters).entries(),
        ].filter(([key]) => key !== "uploads");
      }
      if (strictness && !similar) throw new Error("strictness is for similar.");
      if (similar && (group || summary || review || sort || args.uploads))
        throw new Error(
          "similar ranks results itself. Omit group, summary, review, sort and uploads.",
        );
      // Find Similar: the gallery ranked by likeness to one finished image of the account's.
      if (similar) {
        const upload = media.uploadHandle(owner, similar);
        const found = upload
          ? await media.galleryUpload(owner, upload, signal)
          : await target(similar, 0, signal).then(({ jobId, index }) =>
              media.finishedOutput(owner, jobId, index, { signal }),
            );
        if (found?.type !== "image") throw new Error("Choose a finished image for similar.");
        args.similar = found.id;
        args.strictness = strictness;
      }
      const rating = liked ? "liked" : disliked ? "disliked" : undefined;
      const seeded = sort && seededReviewSort(sort);
      if (review && (group || summary || args.uploads))
        throw new Error(
          "Gallery Review lists individual results. Omit group, summary and uploads.",
        );
      if (review === "unrated" && rating)
        throw new Error("Choose review: all to filter by rating.");
      if (seeded && !review) throw new Error("Random and Variety are Gallery Review sorts.");
      if ((review_seed && !seeded) || (seeded && args.cursor && !review_seed))
        throw new Error(
          "Use review_seed with Random or Variety and pass it again with the cursor.",
        );
      const reviewSeed = seeded ? review_seed || randomUUID() : undefined;
      const view =
        viewed === "all" ? undefined : viewed || (review && !rating ? "unviewed" : undefined);
      if (group) {
        if (args.origin) throw new Error("Origin filters individual results. Omit group.");
        if (sort && !Object.hasOwn(galleryCollectionSortLabels, sort))
          throw new Error("Choose a sort for Chats or Sets.");
        const { query, kind = "image", cursor, limit, before, after } = args;
        if (
          summary ||
          args.uploads ||
          args.model ||
          args.lora ||
          args.aspect ||
          args.size ||
          args.tag ||
          args.comparison
        )
          throw new Error("Grouped search uses query, kind, rating, viewed, dates and sort.");
        if (
          cursor !== undefined &&
          (!/^\d+$/.test(cursor) || !Number.isSafeInteger(Number(cursor)))
        )
          throw new Error("Pass the cursor returned by grouped search.");
        const params = new URLSearchParams({ type: kind, group, q: query, limit: String(limit) });
        if (sort) params.set("sort", sort);
        if (cursor) params.set("offset", cursor);
        if (view) params.set("viewed", view);
        if (rating) params.set("rating", rating);
        if (after) params.set("since", after);
        if (before) params.set("before", `${before}T23:59:59.999Z`);
        const {
          collections,
          nextOffset,
          total,
        }: {
          collections: Collection[];
          nextOffset: number | null;
          total: number;
        } = await media.request("GET", `/api/gallery/collections?${params}`, undefined, owner, {
          signal,
        });
        const scope = group === "chats" ? "chat" : "set";
        return mcpJson({
          collections: collections.map(({ id, title, subject, count }) => ({
            id,
            title,
            ...(subject && { subject }),
            count,
            link: media.galleryUrl(owner, { kind, [scope]: id }),
          })),
          result_count: total,
          ...(nextOffset !== null && { cursor: String(nextOffset) }),
        });
      }
      if (sort && (args.uploads || summary)) throw new Error("Omit sort for uploads or summaries.");
      const sortLabels = review ? galleryReviewSortLabels : gallerySortLabels;
      if (sort && !Object.hasOwn(sortLabels, sort))
        throw new Error(
          review ? "Choose a Gallery Review sort." : "Choose a sort for individual results.",
        );
      if (summary) {
        const found = await media.searchSummary(
          owner,
          { ...args, rating, viewed: view },
          { signal },
        );
        const list = (entries: Counted[]) =>
          entries.map(({ name, count }) => `${name} (${count})`).join(", ") || "none";
        return {
          content: [
            {
              type: "text",
              text: `${found.count}${found.more ? "+" : ""} ${rating || "matching"} results. Profiles: ${list(found.profiles)}. LoRAs: ${list(found.loras)}. Subjects: ${list(found.subjects)}.`,
            },
          ],
          structuredContent: found,
        };
      }
      const {
        hits,
        total,
        cursor,
      }: {
        hits: SearchHit[];
        total?: number;
        cursor?: string;
      } = await media.search(
        owner,
        refs,
        {
          ...args,
          ...(review && !args.kind && { kind: "image" }),
          cursor: args.cursor,
          rating,
          sort,
          viewed: view,
          review,
          reviewSeed,
        },
        { signal },
      );
      const pageInfo = {
        ...(total === undefined ? {} : { total }),
        ...(cursor ? { cursor } : {}),
        ...(review && total !== undefined ? { remaining: total } : {}),
        ...(reviewSeed ? { review_seed: reviewSeed } : {}),
      };
      if (!hits.length)
        return {
          content: [
            {
              type: "text",
              text: args.uploads
                ? args.query
                  ? "No uploads match. Omit query to check recent uploads. If the requested image cannot be identified, use upload_link."
                  : "No uploads match. Use upload_link to let the user send the requested photo to Studio."
                : "Nothing in the gallery matches.",
            },
          ],
          structuredContent: review ? { ...pageInfo, results: [] } : { results: [] },
        };
      if (args.uploads) {
        const results = hits.map((item) => ({
          reference_asset_id: item.assetId,
          result: `${uploadResultPrefix}${item.id}`,
          name: item.filename || "",
          ...(item.source?.title ? { title: item.source.title } : {}),
          created_at: item.createdAt || "",
        }));
        const lines = hits.map((item) =>
          [
            `- ${item.assetId}`,
            `${uploadResultPrefix}${item.id}`,
            shortPrompt(item.source?.title || item.filename || "", 80),
            String(item.createdAt || "").slice(0, 10),
            (item.caption?.text || item.suggestedPrompt) &&
              shortPrompt(item.caption?.text || item.suggestedPrompt, 80),
          ]
            .filter(Boolean)
            .join(" · "),
        );
        return {
          content: [
            {
              type: "text",
              text: `${hits.length === 1 ? "One upload" : `${hits.length} uploads`}, newest first. Pass a confirmed reference in reference_asset_ids. Use the upload: handle in gallery to export or delete. If the requested image cannot be identified, use upload_link.\n\n${lines.join("\n")}`,
            },
          ],
          structuredContent: { results },
        };
      }
      const comparisons = await media.comparisons(
        owner,
        hits.map((item) => item.jobId),
        {
          scope: refs,
          signal,
        },
      );
      // Each output by its own number, which reuse and review take alone.
      const results = hits.map((item) => ({
        ref: item.number ? `#${item.number}` : media.refOf(item.jobId) || item.jobId,
        job_id: item.jobId,
        output_index: item.index,
        link: media.url(owner, item.jobId, item.index),
        rating: item.rating || "unrated",
        ...((item.resultMetadata?.title || item.title) && {
          title: item.resultMetadata?.title || item.title,
        }),
        ...((item.resultSet?.caption || item.caption?.text) && {
          caption: item.resultSet?.caption || item.caption?.text,
        }),
      }));
      const modelOf = await media.itemModels(owner);
      // A line each: its ref, then a gist; Details and the link keep the whole prompt.
      const lines = hits.map((item, position) => {
        const { ref, link, title, caption } = results[position];
        return [
          `- [${ref}](${link})${item.rating === "liked" ? " ♥" : ""}`,
          `user feedback: ${item.rating || "unrated"}`,
          shortPrompt(title || caption || item.prompt || "", 80),
          modelOf(item),
          String(item.createdAt || "").slice(0, 10),
        ]
          .filter(Boolean)
          .join(" · ");
      });
      // The images as one picture, in the order listed; it is drawn only when opened.
      const images = hits.filter((item) => item.type === "image");
      const picture = !images.length
        ? ""
        : `\n\n![Matching images in order](${
            images.length === 1
              ? media.previewUrl(owner, images[0].jobId, images[0].index)
              : media.sheetUrl(
                  owner,
                  images.map((item) => [item.jobId, item.index]),
                )
          })`;
      const counted =
        total === undefined
          ? `${hits.length === 1 ? "One match" : `${hits.length} matches`}`
          : `${hits.length} of ${total} matches`;
      const nextPage =
        cursor &&
        `; pass cursor "${cursor}"${reviewSeed ? ` and review_seed "${reviewSeed}"` : ""} for more`;
      return {
        content: [
          {
            type: "text",
            text: [
              `${counted}, ${args.similar ? "most alike first" : sortLabels[(sort ?? "newest") as keyof typeof sortLabels].toLowerCase()}${nextPage || ""}. Pass a ref (and output_index for a later output) to reuse, review or result.\n\n${lines.join("\n")}${picture}`,
              comparisonContext(comparisons),
            ]
              .filter(Boolean)
              .join("\n\n"),
          },
        ],
        structuredContent: {
          ...pageInfo,
          results,
          ...(comparisons.length ? { comparisons } : {}),
        },
      };
    },
    { readOnlyHint: true },
  );
  tool(
    server,
    "handover",
    "copy chat summary",
    "Handover at 90% context or on request. Include open work and decisions.",
    {
      summary: z.string().trim().min(1).max(12000),
    },
    async ({ summary }, signal) => {
      const scopedJobs: ScopedJob[] = await media.scopeJobs(owner, refs, { signal });
      const jobs = scopedJobs
        .filter(
          ({ job }) =>
            !["done", "completed", "succeeded"].includes(job.status) ||
            job.outputs?.some((output) => mcpOutputPath(output.url)),
        )
        .slice(-12);
      const results = jobs.map(
        ({ jobId, ref, job }) =>
          `- ${ref}: job_id ${jobId} (${job.status}) — ${media.pageUrl(owner, jobId)}`,
      );
      const comparisons: ComparisonWinner[] = await media.comparisons(
        owner,
        jobs.map(({ jobId }) => jobId),
        {
          scope: refs,
          signal,
        },
      );
      const handover = [
        "Continue this Studio task.",
        "",
        summary,
        "",
        "Studio Results",
        ...results,
        ...comparisons.flatMap(({ link, winner }) =>
          winner
            ? [
                `- Comparison winner: job_id ${winner.job_id}, output_index ${winner.output_index} — ${link}`,
              ]
            : [],
        ),
        "",
        "Use the job_id values above in the new chat; result numbers are local to the old chat. Do not regenerate or poll unless asked.",
      ].join("\n");
      return { content: [{ type: "text", text: handover }] };
    },
    { readOnlyHint: true },
  );
  tool(
    server,
    "review",
    "review image",
    "Judge, compare or improve images only when asked. compare_to, also and sets add images.",
    {
      ...output,
      compare_to: z.string().min(1).max(200).optional(),
      compare_to_output_index: z.number().int().min(0).max(999).default(0),
      also: z
        .array(z.string().min(1).max(200))
        .max(
          maxJobsPerCall - 1,
          `also takes at most ${maxJobsPerCall - 1} images; review the rest in another call only if asked.`,
        )
        .optional(),
    },
    async ({ job_id, output_index, compare_to, compare_to_output_index, also = [] }, signal) => {
      // A whole set's ref stands for each of its images.
      const entries = [job_id, ...also].flatMap<ReviewEntry>((value, place) => {
        const whole = media.setOutputs(owner, refs, value);
        return whole
          ? whole.map(({ jobId, index }: OutputTarget) => ({
              label: `${media.refOf(jobId) || value}${String.fromCharCode(97 + index)}`,
              target: { jobId, index },
            }))
          : [{ label: value, value, index: place ? 0 : output_index }];
      });
      const shown = entries.slice(0, maxSplitJobs);
      const resolved = async (entry: ReviewEntry) =>
        "target" in entry ? entry.target : target(entry.value, entry.index, signal);
      // One call for many results keeps the chat's tool steps narrow; LibreChat shrinks every
      // earlier tool call it keeps in context by the widest parallel step.
      const [first, ...rest] = shown;
      const groups: ReviewGroup[] = [
        {
          label: first.label,
          targets: [
            await resolved(first),
            ...(compare_to ? [await target(compare_to, compare_to_output_index, signal)] : []),
          ],
        },
        ...(await Promise.all(
          rest.map(async (entry) => {
            try {
              return { label: entry.label, targets: [await resolved(entry)] };
            } catch (error) {
              return { label: entry.label, error: (error as Error).message };
            }
          }),
        )),
      ];
      // Work about to finish is waited for briefly, together; the rest is listed with its wait.
      const jobs: Map<string, JobStatus> = await media.settle(
        owner,
        [...new Set(groups.flatMap(({ targets = [] }) => targets.map(({ jobId }) => jobId)))],
        reviewWaitSeconds,
        { signal },
      );
      const unfinished = ({ targets = [] }: ReviewGroup) =>
        targets.filter(({ jobId }) => !jobs.get(jobId)!.done).map(({ jobId }) => jobId);
      const ready = groups.filter(
        (group): group is ReviewGroup & { targets: OutputTarget[] } =>
          Boolean(group.targets) && !group.error && !unfinished(group).length,
      );
      // Several results go as one picture: chats such as LibreChat keep only the first few images
      // a tool returns. One that can't be reviewed falls back to an answer each.
      const together =
        ready.length > 1
          ? await media
              .review(
                owner,
                ready.flatMap(({ targets = [] }) => targets),
                { scope: refs, signal },
              )
              .catch((error) => {
                if (signal.aborted) throw error;
                return null;
              })
          : null;
      const replies = together
        ? [together]
        : await Promise.all(
            ready.map(async (group, index) => {
              if (groups.length === 1)
                return media.review(owner, group.targets, { scope: refs, signal });
              try {
                return await media.review(owner, group.targets, {
                  scope: refs,
                  signal,
                  brief: !index,
                });
              } catch (error) {
                return {
                  content: [
                    { type: "text" as const, text: `${group.label}: ${(error as Error).message}` },
                  ],
                };
              }
            }),
          );
      const failed = groups
        .filter((group) => group.error)
        .map(({ label, error }) => ({ type: "text", text: `${label}: ${error}` }));
      const waiting = [...new Set(groups.flatMap(unfinished))].map((jobId) => {
        const job = jobs.get(jobId)!;
        const end = job.progress?.endsAt;
        const left = end !== undefined && Number.isFinite(end) ? Math.max(0, end - Date.now()) : 0;
        const ref = media.refOf(jobId);
        return {
          job_id: jobId,
          ...(ref ? { ref } : {}),
          status: job.status || "running",
          line: `[${ref || "Result"}](${media.pageUrl(owner, jobId)}) ${job.status || "running"}${readyIn(left, job.ahead)}`,
          ...(left ? { eta_seconds: Math.round(left / 1000) } : {}),
          ...(Number.isInteger(job.ahead) ? { jobs_ahead: job.ahead } : {}),
        };
      });
      const pending = waiting.length
        ? [
            {
              type: "text",
              text: `Not finished yet, so not reviewed: ${waiting.map(({ line }) => line).join("; ")}. ${ready.length ? "Reply with the review of the rest and" : "Reply now with the links and"} offer to review these once done; do not poll.`,
            },
          ]
        : [];
      const more =
        entries.length > shown.length
          ? [
              {
                type: "text",
                text: `Reviewed the first ${shown.length} of ${entries.length} images; review the rest in another call if asked.`,
              },
            ]
          : [];
      return {
        content: [...replies.flatMap((reply) => reply.content), ...failed, ...pending, ...more],
        ...(waiting.length
          ? { structuredContent: { waiting: waiting.map(({ line: _line, ...item }) => item) } }
          : {}),
      };
    },
    { readOnlyHint: true },
  );
  tool(
    server,
    "cancel",
    "cancel",
    "Cancel a job when the user asks.",
    job,
    async ({ job_id }, signal) => {
      const id = await resolve(job_id, signal);
      media.own(owner, id);
      const answer = await media.request(
        "POST",
        `/api/jobs/${encodeURIComponent(id)}/cancel`,
        {},
        owner,
      );
      const note =
        answer.finished === true
          ? `It had already ${answer.status === "cancelled" ? "been cancelled" : "finished"}; nothing changed.`
          : answer.status && answer.status !== "cancelled"
            ? "Stop requested, but it was already running: it may still finish and be saved."
            : "";
      return mcpJson(note ? { ...answer, note } : answer);
    },
    { destructiveHint: true },
  );
  tool(
    server,
    "upload",
    "upload reference",
    `Upload PNG, JPEG or WebP as base64 (max ${maxUploadMegabytes} MB).`,
    {
      // Left unbounded below so an empty file gets upload's own advice, not a schema refusal.
      content_base64: z.string().max(maxUploadBase64),
      filename: z.string().default("reference.png"),
    },
    async ({ content_base64, filename }) =>
      mcpJson(await media.uploads.fromBase64(owner, content_base64, filename)),
  );
  tool(server, "upload_link", "upload link", "One-time upload link. Wait.", {}, async () => {
    const { url, expires, reference } = media.uploads.link(owner);
    return {
      content: [
        {
          type: "text",
          text: `Ask the user to open this link and upload the photo they attached. Once they have, pass ${reference} to generate in reference_asset_ids. It works once, for ${uploadLinkMinutes} minutes.\n\n[Upload Photo](${url})`,
        },
      ],
      structuredContent: {
        link: url,
        reference_asset_id: reference,
        expires_at: new Date(expires).toISOString(),
      },
    };
  });
}
