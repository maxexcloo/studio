import crypto from "node:crypto";

import { compareVariants, letter } from "../../shared/compare.ts";
import { isCloudProfile } from "../../shared/profiles.ts";
import type { ModelProfile } from "../model/models.ts";
import { savedDocument, writeRuntimeDocument } from "../persistence/runtime.ts";
import { maxJobsPerCall, maxSplitJobs, mcpGenerationCount } from "./controls.ts";
import { aboutTime, readyIn, scopeMarkdown } from "./media-replies.ts";
import type { McpMedia } from "./media.ts";
import type { assertProjectReuse } from "./project.ts";
import { compactGuide } from "./prompting.js";
import { tierOf, waitingNote, workerState } from "./tiers.ts";

type QueuedJob = {
  job_id: string;
  ref: string;
  link: string;
  prompt_index: number;
  status?: string;
  images?: number;
  prompt?: string;
};
export type QueuedSubmission = {
  status: string;
  jobs: QueuedJob[];
  error?: string;
  ignored?: string;
  comparison?: string;
  estimate?: { firstMs: number; nextMs: number } | null;
};
export type QueuePlan = Record<string, unknown> & {
  count?: number;
  prompts?: string[];
  titles?: (string | undefined)[];
  captions?: (string | undefined)[];
  result_set?: Record<string, unknown>;
  seed?: number;
  same_seed?: boolean;
};
export type CheckSubmission = (
  profile: ModelProfile,
  input: Parameters<typeof assertProjectReuse>[2],
) => string | void;
export type SetEntry = {
  plan: Record<string, unknown> & {
    prompts?: string[];
    result_set?: { character?: { id?: string } };
  };
  queued: Pick<QueuedSubmission, "jobs">;
};
type ModelSet = { profile: ModelProfile; label?: string; queued: QueuedSubmission };
type ComparisonSet = Omit<ModelSet, "queued"> & {
  queued: Pick<QueuedSubmission, "jobs" | "error">;
};
type LinkedComparison = { title: string; link: string };
type GuideHistory = Record<string, { at: number; uses: number }>;

export const outputCount = (jobs: readonly Pick<QueuedJob, "images">[]) =>
  jobs.reduce((total, job) => total + (job.images || 1), 0);

/** The set's number, with ways to name its images that the set actually has. */
export const setNote = (number: number, entries: readonly SetEntry[]) => {
  if (!number) return "";
  const items = entries.flatMap(({ plan, queued }) =>
    (plan.prompts || []).map((_, index) =>
      (queued.jobs || [])
        .filter((job) => job.prompt_index === index)
        .reduce((sum, job) => sum + (job.images || 1), 0),
    ),
  );
  const last = String.fromCharCode(96 + Math.max(1, items.at(-1) || 1));
  const examples = [
    ...(items.reduce((sum, count) => sum + count, 0) > 1
      ? [`"set ${number} B": second image`]
      : []),
    ...(items.length > 1
      ? [`"set ${number} ${items.length}${last}": item ${items.length}, image ${last}`]
      : []),
  ];
  return `Set ${number}${examples.length ? ` (${examples.join("; ")})` : ""}. `;
};
/** A reply naming its set in structuredContent too. */
export const withSet = <Reply extends { structuredContent?: Record<string, unknown> }>(
  reply: Reply,
  number: number,
) =>
  number
    ? { ...reply, structuredContent: { ...reply.structuredContent, set: `set ${number}` } }
    : reply;

// LibreChat summarises long chats, dropping a guide sent early, so generate sends it again after this many
// generates or minutes on the same model; a compact guide costs about as much context as one reply.
const guideResendGenerates = 8;
const guideResendMs = 30 * 60_000;
const maxGuideKeys = 4096;

/**
 * Which guides each conversation has been sent, in the runtime store so a rollout or another
 * replica doesn't resend them. `due` counts a use and reports whether the guide is due; it reads
 * and writes synchronously, so concurrent calls attach a guide once.
 */
export function createGuideLog({ dataDir }: { dataDir: string }) {
  const all = () => (savedDocument(dataDir, "mcp-guides") as GuideHistory | undefined) ?? {};
  const save = (saved: GuideHistory) => {
    const keys = Object.keys(saved);
    for (const old of keys.slice(0, Math.max(0, keys.length - maxGuideKeys))) delete saved[old];
    writeRuntimeDocument(dataDir, "mcp-guides", saved);
  };
  return {
    due(key: string) {
      const saved = all();
      const sent = saved[key];
      if (sent && sent.uses < guideResendGenerates && Date.now() - sent.at < guideResendMs) {
        sent.uses++;
        save(saved);
        return false;
      }
      delete saved[key];
      saved[key] = { at: Date.now(), uses: 1 };
      save(saved);
      return true;
    },
    forget(key: string) {
      const saved = all();
      delete saved[key];
      save(saved);
    },
  };
}
export function createGenerationResults({
  media,
  owner,
  refs,
  conversation,
  turn,
  reviewedGuides,
}: {
  media: McpMedia;
  owner: string;
  refs: string;
  conversation: string;
  turn?: string;
  reviewedGuides: ReturnType<typeof createGuideLog>;
}) {
  const guideKey = (profileId: string) => JSON.stringify([refs, profileId]);
  const review = (profileId: string) => reviewedGuides.due(guideKey(profileId));

  /** What to say about a queued profile whose worker isn't running; Cloud only as a suggestion the account can take. */
  const waiting = async (profile: ModelProfile) =>
    workerState[profile.availability ?? ""]
      ? waitingNote(profile, (await media.profiles(profile.kind, owner)).some(isCloudProfile))
      : "";
  /** A submission's reply: finished markdown when every job ends within the wait, otherwise result links for the queued jobs, which end the agent's turn. */
  // What a submission left out (media.queue), said before anything else so the chat can tell the user.
  const ignoredNote = (submission: QueuedSubmission) =>
    submission.ignored ? `${submission.ignored} ` : "";
  // `chosen`: what picked the model, "request" (this call), "chat" (kept from an earlier call),
  // "project" (the chat's project allows only it) or "studio" (its automatic pick).
  const respond = async (
    submission: QueuedSubmission,
    profile: ModelProfile,
    signal?: AbortSignal,
    guide = "",
    promptSource = "exact",
    note = "",
    chosen = "",
  ) => {
    const label = profile.label || profile.id;
    // Iterations that rebuild a whole generate call drift from the result; reuse keeps its settings.
    const followUp = `To change or animate one later, call reuse with its ref (such as "${submission.jobs[0]?.ref || "result 1"}") and its full prompt revised (status shows it).`;
    const {
      ends: [endsAt],
      ahead,
    } = await media.finishTimes(owner, [submission], { signal });
    const left = endsAt === null ? 0 : Math.max(0, endsAt - Date.now());
    const accepted = outputCount(submission.jobs);
    const resultCount = `${accepted} ${profile.kind || "image"}${accepted === 1 ? "" : "s"}`;
    const structured = {
      status: submission.status,
      accepted,
      profile: {
        id: profile.id,
        label,
        tier: tierOf(profile),
        ...(isCloudProfile(profile) ? { remote: true } : {}),
        ...(chosen ? { chosen } : {}),
      },
      prompt_source: promptSource,
      ...(left ? { eta_seconds: Math.round(left / 1000) } : {}),
      ...(ahead === undefined ? {} : { jobs_ahead: ahead }),
      jobs: submission.jobs.map(({ job_id, ref, link, status, images }) => ({
        job_id,
        ref,
        link,
        ...(status ? { status } : {}),
        ...(images ? { images } : {}),
      })),
    };
    // The profile's guide follows its first use in a conversation, so the agent applies it to later prompts.
    const extra = guide
      ? [
          {
            type: "text",
            text: `Prompting guide for ${label} (its essentials; models with full_guide has pitfalls and examples); apply it to later prompts: ${guide}`,
          },
        ]
      : [];
    const links = media.scopeLinks(
      owner,
      profile.kind,
      submission.jobs.map(({ job_id }) => job_id),
      conversation,
    );
    const compare = submission.comparison ? media.compareUrl(owner, submission.comparison) : "";
    const shown =
      submission.jobs.length > maxSplitJobs && links.set
        ? submission.jobs.slice(0, maxJobsPerCall)
        : submission.jobs;
    const pending = [
      ...(compare ? [`[Compare Side by Side](${compare})`] : []),
      ...shown.map(
        ({ ref, link, images }) =>
          `[${ref[0].toUpperCase()}${ref.slice(1)}](${link})${images ? ` (${images} images)` : ""}`,
      ),
      ...(shown.length < submission.jobs.length ? ["Open This Set for all results"] : []),
      scopeMarkdown(links, profile.kind),
    ].join(" · ");
    const message =
      submission.status === "queued"
        ? `Queued on ${label}${readyIn(left, ahead)}. ${ignoredNote(submission)}${note}${await waiting(profile)}Studio accepted ${resultCount} in this batch. Queue any further requested batches, then share the links. Call result only if asked. Never poll or resubmit. ${followUp}`
        : `${submission.error} ${ignoredNote(submission)}${note}Studio accepted ${resultCount} in this batch. Share the links; never resubmit.`;
    return {
      content: [{ type: "text", text: `${message}\n\n${pending}` }, ...extra],
      structuredContent: {
        ...structured,
        links,
        ...(compare ? { compare } : {}),
        ...(submission.error ? { error: submission.error } : {}),
      },
    };
  };
  /**
   * `compareVariants` single-image sets become one labelled side-by-side page (compareUrl), or "" when the run
   * doesn't fit one (videos, several images per model, a refused set) or the comparison can't be saved.
   * A one-thing comparison (`axis`) letters its options, which the chat's "B" then picks (variants).
   */
  const comparisonOf = async (
    sets: readonly ComparisonSet[],
    {
      axis,
      project,
      title,
      offer = true,
    }: { axis?: string; project?: { id: string } | null; title?: string; offer?: boolean } = {},
  ) => {
    const jobs = sets.map(({ queued }) => queued.jobs || []);
    if (
      sets.length < compareVariants.min ||
      sets.length > compareVariants.max ||
      sets.some(({ profile, queued }) => profile.kind === "video" || queued.error) ||
      jobs.some((list) => list.length !== 1)
    )
      return "";
    try {
      const labels = sets.map(({ profile, label }, index) =>
        `${axis ? `${letter(index)} · ` : ""}${label || profile.label || profile.id}`.slice(0, 80),
      );
      const { id = "" } = await media.request(
        "POST",
        "/api/comparisons",
        {
          jobIds: jobs.map(([job]) => job.job_id),
          labels,
          ...(axis ? { axis } : {}),
          ...(title ? { title } : {}),
          ...(axis && project ? { projectId: project.id } : {}),
        },
        owner,
      );
      if (id && axis && offer)
        media.offer(
          owner,
          refs,
          id,
          jobs.map(([job]) => job.job_id),
        );
      return id && media.compareUrl(owner, id);
    } catch {
      return "";
    }
  };
  /** Several models' sets as one reply: a line of result links per model with its expected wait, without waiting for any. */
  const respondSets = async (
    sets: readonly ModelSet[],
    note = "",
    signal?: AbortSignal,
    compare = "",
    axis = "",
    comparisons?: readonly LinkedComparison[],
  ) => {
    const link = ({ ref, link: url }: QueuedJob) =>
      `[${ref[0].toUpperCase()}${ref.slice(1)}](${url})`;
    const now = Date.now();
    const left = (
      await media.finishTimes(
        owner,
        sets.map(({ queued }) => queued),
        { signal },
      )
    ).ends.map((endsAt: number | null) => (endsAt === null ? 0 : Math.max(0, endsAt - now)));
    const lines = sets.map(
      ({ profile, label, queued }, index) =>
        `${axis ? `${letter(index)} · ` : ""}${label || profile.label || profile.id}: ${queued.error || queued.jobs.map(link).join(" · ")}${left[index] ? ` (${aboutTime(left[index])})` : ""}${queued.ignored ? ` ${queued.ignored}` : ""}`,
    );
    const kind = sets[0].profile.kind;
    const links = media.scopeLinks(
      owner,
      kind,
      sets.flatMap(({ queued }) => queued.jobs.map(({ job_id }) => job_id)),
      conversation,
    );
    const first = sets.find(({ queued }) => queued.jobs?.length)?.queued.jobs[0].ref || "result 1";
    const waits = [...new Set(await Promise.all(sets.map(({ profile }) => waiting(profile))))].join(
      "",
    );
    const saved = comparisons?.filter(({ link }) => link) ?? [];
    const comparisonLinks = saved.map(({ title, link }) => `[${title}](${link})`).join("\n");
    const intro = comparisons
      ? `Saved ${saved.length} of ${comparisons.length} requested side-by-side comparisons. ${saved.length < comparisons.length ? "Some queued images do not have a comparison. Share that separately and do not resubmit them. " : ""}Share the comparison links below.`
      : axis && compare
        ? `Queued options A–${letter(sets.length - 1)} varying ${axis} at one seed; the user picks a letter (variants pick).`
        : axis
          ? "Images were queued, but the side-by-side comparison could not be saved. Do not claim a comparison exists or resubmit the jobs."
          : `Queued ${sets.length} sets, one per model.`;
    return {
      content: [
        {
          type: "text",
          text: `${intro} ${note}${waits}Queue any further requested batches, then share the links below. Call result only if asked. Never poll or resubmit. To change or animate one later, call reuse with its ref (such as "${first}") and its full prompt revised (status shows it).${compare ? " Share the side-by-side comparison link first." : ""}\n\n${comparisonLinks ? `${comparisonLinks}\n\n` : ""}${compare ? `[Compare Side by Side](${compare})\n` : ""}${comparisons && saved.length === comparisons.length ? "" : `${lines.join("\n")}\n`}${scopeMarkdown(links, kind)}`,
        },
      ],
      structuredContent: {
        status: "queued",
        ...(compare ? { compare } : {}),
        ...(comparisons ? { comparisons } : {}),
        links,
        sets: sets.map(({ profile, label, queued }, index) => ({
          profile: { id: profile.id, label: profile.label || profile.id },
          ...(label ? { label } : {}),
          ...(left[index] ? { eta_seconds: Math.round(left[index] / 1000) } : {}),
          jobs: (queued.jobs || []).map(({ job_id, ref, link: url }) => ({
            job_id,
            ref,
            link: url,
          })),
          ...(queued.error ? { error: queued.error } : {}),
        })),
      },
    };
  };
  /**
   * Records a call's queued submissions (each `{ plan, queued }`) as the conversation's next set
   * and answers its number, or 0 when nothing queued.
   */
  const recordSet = (entries: readonly SetEntry[]) =>
    entries.some(({ queued }) => queued.jobs?.length)
      ? media.addSet(owner, refs, {
          plans: entries.map(({ plan, queued }) => {
            // A rerun draws a new seed.
            const { prompts = [], seed: _seed, ...args } = plan;
            return {
              args,
              prompts,
              jobs: (queued.jobs || []).map((job) => ({
                id: job.job_id,
                prompt: job.prompt_index,
                images: job.images || 1,
              })),
            };
          }),
        })
      : 0;
  const interrupted = (entries: readonly SetEntry[], number: number, error: unknown) => {
    const jobs = entries.flatMap(({ queued }) => queued.jobs);
    const message = error instanceof Error ? error.message : String(error);
    return withSet(
      {
        content: [
          {
            type: "text",
            text: `${setNote(number, entries)}These jobs were accepted before the reply was interrupted: ${message} Share their links and end your turn; never resubmit.\n\n${jobs.map(({ ref, link }) => `[${ref[0].toUpperCase()}${ref.slice(1)}](${link})`).join(" · ")}`,
          },
        ],
        structuredContent: { status: "queued", jobs },
      },
      number,
    );
  };
  /**
   * Queues a submission with the request behind it. The profile's guide goes to a conversation that has
   * not had it, marked before any wait, so the chat writes its later prompts itself.
   */
  const submit = async (
    profile: ModelProfile,
    args: QueuePlan,
    record: Record<string, unknown> = {},
    { guide = true, validate }: { guide?: boolean; validate?: CheckSubmission | null } = {},
  ) => {
    const fresh = guide && review(profile.id);
    // Transport chunks share one set; each prompt keeps its own execution batch.
    const count = args.count ?? mcpGenerationCount;
    const size = Math.max(1, Math.floor(maxJobsPerCall / count));
    const prompts = args.prompts || [""];
    const queueSet = crypto.randomUUID();
    let queued: QueuedSubmission | undefined;
    try {
      for (let at = 0; at < prompts.length; at += size) {
        const part: QueuedSubmission = await media
          .queue(
            owner,
            prompts.length > size
              ? {
                  ...args,
                  prompts: prompts.slice(at, at + size),
                  ...(args.titles ? { titles: args.titles.slice(at, at + size) } : {}),
                  ...(args.captions ? { captions: args.captions.slice(at, at + size) } : {}),
                  ...(args.result_set ? { result_set: { ...args.result_set, first: at } } : {}),
                  ...(args.seed !== undefined && Number.isInteger(args.seed) && !args.same_seed
                    ? { seed: args.seed + at * count }
                    : {}),
                }
              : args,
            refs,
            { ...record, ...(conversation ? { conversation, turn } : {}) },
            queueSet,
            validate,
          )
          .catch((error: unknown) => {
            if (!queued) throw error;
            return {
              status: "partially_queued",
              jobs: [],
              error: `Further submission failed; retain returned jobs before retrying. ${error instanceof Error ? error.message : String(error)}`,
            };
          });
        part.jobs = part.jobs.map((job) => ({ ...job, prompt_index: at + job.prompt_index }));
        queued = queued
          ? {
              ...queued,
              ...(part.error ? { status: part.status, error: part.error } : {}),
              jobs: [...queued.jobs, ...part.jobs],
            }
          : part;
        if (queued.error) break;
      }
      if (queued && prompts.length > size && count <= maxJobsPerCall && !queued.error)
        queued.ignored = `${queued.ignored ? `${queued.ignored} ` : ""}Queued ${outputCount(queued.jobs)} images in batches of up to ${size * count}.`;
      return {
        queued: queued!,
        guide: fresh ? compactGuide(profile.prompting, Infinity, { essentials: true }) : "",
      };
    } catch (error) {
      // A refused submission delivered no guide, so the next attempt carries it.
      if (fresh) reviewedGuides.forget(guideKey(profile.id));
      throw error;
    }
  };
  return { comparisonOf, interrupted, recordSet, respond, respondSets, review, submit };
}
