// Lettered options: one result varied in one thing, side by side (domain/compare.ts), and the user's pick.
import { z } from "zod";

import { compareVariants, comparisonTitle, letter } from "../../shared/compare.ts";
import { prepareLoras } from "./controls.js";
import { mcpJson, outputIndex, scopeMarkdown } from "./media.js";

const comparisonPath = "/api/comparisons";
const pageSize = 20;

/** Registers variants: offer lettered options of a result, or record which one the user picked. */
export function registerVariantsTool({
  tool,
  server,
  media,
  owner,
  refs,
  chat,
  turn,
  resolveOutput,
}) {
  const api = (method, path, body, signal) => media.request(method, path, body, owner, { signal });
  const link = (id) => `${media.publicUrl}/compare/${encodeURIComponent(id)}`;
  const summary = ({
    id,
    createdAt,
    title,
    axis,
    prompt,
    dream,
    card,
    rating,
    variants,
    vote,
    winnerItemId,
    sourceComparisonId,
  }) => ({
    id,
    link: link(id),
    title: title || dream?.question || card?.name || comparisonTitle(prompt, axis),
    created_at: createdAt,
    rating,
    variants: variants.length,
    has_winner: Boolean(winnerItemId || vote),
    ...(sourceComparisonId ? { source_comparison: link(sourceComparisonId) } : {}),
  });
  const shown = (comparison) => {
    const items = comparison.variants.map(({ item }) => item).filter(Boolean);
    media.noteNumbers(items);
    media.adopt(owner, refs, { jobs: items.map(({ jobId }) => jobId).filter(Boolean) });
    const variants = comparison.variants.map(({ jobId, label, item }, index) => {
      const output = outputIndex(item ?? {});
      return {
        choice: letter(index),
        label,
        status: item?.status ?? "unavailable",
        type: item?.type,
        winner: Boolean(item && item.id === comparison.winnerItemId),
        ...(item &&
          jobId && {
            job_id: jobId,
            output_index: output,
            ref: media.refOf(jobId, output),
            link: media.pageUrl(owner, jobId, output),
          }),
      };
    });
    return { ...summary(comparison), variants };
  };
  const pickInfo = (voted) => {
    const winner = voted.variants.find(({ jobId, item }) =>
      voted.winnerItemId ? item?.id === voted.winnerItemId : jobId === voted.vote,
    );
    return {
      picked: winner?.label ?? null,
      ...(voted.proposal
        ? {
            note: `Tell the user Dream now proposes this ${voted.axis} for ${voted.proposal.name}'s brief; they can accept it in Studio's Dream › Projects Inbox.`,
          }
        : {}),
    };
  };
  tool(
    server,
    "variants",
    "offer variants",
    "Compare, preview, rerun, pick, rate.",
    {
      result: z.string().min(1).optional(),
      results: z
        .array(z.string().min(1))
        .min(compareVariants.min)
        .max(compareVariants.max)
        .optional(),
      axis: z.string().trim().min(1).max(40).optional(),
      options: z
        .array(
          z.object({
            label: z.string().trim().min(1),
            prompt: z.string().trim().min(1).optional(),
            seed: z.number().optional(),
            resolution: z.string().optional(),
            loras: z
              .record(z.string().min(1), z.number().finite())
              .optional()
              .describe("Name to strength. Omit inherits. {} clears."),
          }),
        )
        .min(compareVariants.min)
        .max(compareVariants.max)
        .optional(),
      pick: z.string().min(1).nullable().optional(),
      comparison_id: z.string().trim().min(1).optional(),
      cursor: z.number().int().nonnegative().optional(),
      rating: z.enum(["liked", "disliked"]).nullable().optional(),
      again: z.boolean().optional(),
      choices: z.string().optional().describe("Rerun letters (AC)."),
      preview: z.boolean().optional(),
    },
    async (
      {
        result,
        results,
        axis,
        options,
        pick,
        comparison_id,
        cursor,
        rating,
        again,
        choices,
        preview,
      },
      signal,
    ) => {
      if (choices !== undefined && !(comparison_id && again))
        throw new Error("Pass comparison_id and again with choices.");
      if (comparison_id) {
        if (
          result ||
          results ||
          axis ||
          options ||
          cursor !== undefined ||
          (preview && !again) ||
          [pick !== undefined, rating !== undefined, Boolean(again)].filter(Boolean).length > 1
        )
          throw new Error("Choose one saved comparison action.");
        const path = `${comparisonPath}/${encodeURIComponent(comparison_id)}`;
        if (again) {
          const compared = await api(
            "POST",
            `${path}/again`,
            {
              ...(chat
                ? { chat: { conversationId: chat, ...(turn ? { turnId: turn } : {}) } }
                : {}),
              ...(choices !== undefined ? { choices } : {}),
              ...(preview ? { preview } : {}),
            },
            signal,
          );
          if (preview)
            return mcpJson({
              ...compared,
              source_comparison: link(comparison_id),
              note: "Use sourceChoice letters in choices to rerun selected variants.",
            });
          const jobs = compared.variants.map(({ jobId }) => jobId);
          const result = shown(compared);
          for (const { jobId, item } of compared.variants)
            media.recordPrompt(jobId, {
              kind: "image",
              set: compared.id,
              ...(item?.resultSet ? { resultSet: item.resultSet } : {}),
              ...(chat ? { chat } : {}),
              ...(turn ? { turn } : {}),
            });
          media.offer(owner, refs, compared.id, jobs);
          return mcpJson({
            ...result,
            ...(compared.skipped ? { skipped: compared.skipped } : {}),
            note: "Queued. Share the comparison link and end the turn.",
          });
        }
        if (rating !== undefined)
          return mcpJson(await api("PUT", `${path}/rating`, { rating }, signal));
        if (pick === null)
          return mcpJson(pickInfo(await api("PUT", `${path}/vote`, { itemId: null }, signal)));
        const comparison = await api("GET", path, undefined, signal);
        if (pick) {
          const choice = pick.trim().toUpperCase();
          const item = comparison.variants.find((_, index) => letter(index) === choice)?.item;
          if (item?.status !== "done") throw new Error("Pick the letter of a finished variant.");
          return mcpJson(
            pickInfo(await api("PUT", `${path}/vote`, { itemId: item.id, by: "chat" }, signal)),
          );
        }
        return mcpJson(shown(comparison));
      }
      if (
        preview &&
        (!result ||
          !axis ||
          !options ||
          results ||
          pick !== undefined ||
          cursor !== undefined ||
          rating !== undefined ||
          again)
      )
        throw new Error("Preview takes a source result, axis and options.");
      if (again) throw new Error("Pass comparison_id to run it again.");
      if (results) {
        if (result || options || pick !== undefined || rating !== undefined || cursor !== undefined)
          throw new Error("Pass results and an optional axis for a new comparison.");
        const outputs = await Promise.all(results.map((value) => resolveOutput(value, signal)));
        const jobIds = outputs.map(({ jobId }) => jobId);
        for (const id of jobIds) media.own(owner, id);
        const jobs = new Map(
          await Promise.all(
            [...new Set(jobIds)].map(async (id) => [
              id,
              await media.galleryJob(id, owner, { signal }),
            ]),
          ),
        );
        const itemIds = outputs.map(({ jobId, index = 0 }, position) => {
          const job = jobs.get(jobId);
          const id = job.outputs?.[index]?.galleryItemId;
          if (job.kind !== "image" || !id)
            throw new Error(`${results[position]} is not a finished image.`);
          return id;
        });
        if (new Set(itemIds).size !== itemIds.length) throw new Error("Choose different images.");
        const comparison = await api("POST", comparisonPath, { jobIds, itemIds, axis }, signal);
        return mcpJson(shown(comparison));
      }
      if (pick === null || rating !== undefined) throw new Error("Pass comparison_id.");
      if (pick)
        return mcpJson(
          pickInfo(await media.pick(owner, refs, await resolveOutput(pick, signal), signal)),
        );
      if (!result && !axis && !options) {
        const { comparisons } = await api("GET", comparisonPath, undefined, signal);
        const start = cursor ?? 0;
        const end = start + pageSize;
        return mcpJson({
          comparisons: comparisons.slice(start, end).map(summary),
          ...(end < comparisons.length && { next_cursor: end }),
        });
      }
      if (!result || !axis || !options)
        throw new Error("Pass result, axis and options to offer variants, or pick.");
      const found = await resolveOutput(result, signal);
      const item = await media.source(owner, found.jobId, found.index || 0);
      let variants = options.map(({ loras, ...option }) =>
        loras === undefined
          ? option
          : {
              ...option,
              loras: Object.entries(loras).flatMap(([name, strength]) =>
                strength === 0 ? [] : [{ name, strength }],
              ),
            },
      );
      if (variants.some((option) => option.loras?.length)) {
        const [profiles, infos] = await Promise.all([
          media.profiles("image", owner),
          media.loraInfos(owner),
        ]);
        const { profileId, profileBackend, referenceAssets } = item.settings;
        const base = profiles.find(({ id }) => id === profileId);
        if (!base) throw new Error("The image's model is unavailable.");
        const references = Boolean(referenceAssets?.length);
        const run = media.runProfile(base, { backend: profileBackend, references, loras: true });
        const profile = references ? { ...run, ...run.imageModes?.reference } : run;
        variants = variants.map((option) => {
          if (!option.loras?.length) return option;
          const notes = [];
          const stack = prepareLoras(profile, infos, option.loras, notes);
          if (notes.length) throw new Error(`${option.label}: ${notes.join(" ")}`);
          if (stack.length !== option.loras.length)
            throw new Error(`Choose different LoRAs for "${option.label}".`);
          return { ...option, loras: stack.map(({ name, strength }) => ({ name, strength })) };
        });
      }
      const project =
        chat && !preview
          ? await media
              .request("POST", "/api/dream/projects/activity", { chat }, owner, { signal })
              .then(
                (answer) => answer.project,
                () => null,
              )
          : null;
      const made = await media.request(
        "POST",
        `${comparisonPath}/variants`,
        {
          itemId: item.id,
          axis,
          ...(project ? { projectId: project.id } : {}),
          ...(chat ? { chat: { conversationId: chat, ...(turn ? { turnId: turn } : {}) } } : {}),
          variants,
          ...(preview ? { preview } : {}),
        },
        owner,
        { signal },
      );
      if (preview)
        return mcpJson({
          ...made,
          note: "Review these options. Call variants without preview to queue them.",
        });
      const jobs = made.variants.map(({ jobId }) => jobId);
      media.adopt(owner, refs, { jobs });
      media.noteNumbers(made.variants.map((variant) => variant.item).filter(Boolean));
      for (const jobId of jobs)
        media.recordPrompt(jobId, {
          kind: "image",
          set: made.id,
          resultSet: { id: made.id },
          ...(chat ? { chat } : {}),
          ...(turn ? { turn } : {}),
        });
      const compare = link(made.id);
      const links = media.scopeLinks(owner, "image", jobs, chat);
      media.offer(owner, refs, made.id, jobs);
      const source = media.refOf(found.jobId) || "the result";
      const lines = made.variants.map(
        ({ jobId, label }) =>
          `[${label}](${media.pageUrl(owner, jobId)}) ${media.refOf(jobId) || ""}`,
      );
      return {
        content: [
          {
            type: "text",
            text: `Queued options ${letter(0)}–${letter(jobs.length - 1)} of ${source}, varying ${axis}. Share the comparison link and options, ask the user to pick a letter, and end your turn.\n\n[Compare Side by Side](${compare})\n${lines.join("\n")}\n${scopeMarkdown(links, "image")}`,
          },
        ],
        structuredContent: { compare, title: made.title, links },
      };
    },
  );
}
