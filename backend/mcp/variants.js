// Lettered options: one result varied in one thing, side by side (domain/compare.ts), and the user's pick.
import { z } from "zod";

import { compareVariants, comparisonTitle, letter } from "../../shared/compare.ts";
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
    axis,
    prompt,
    dream,
    card,
    rating,
    variants,
    vote,
    winnerItemId,
  }) => ({
    id,
    link: link(id),
    title: dream?.question || card?.name || comparisonTitle(prompt, axis),
    created_at: createdAt,
    rating,
    variants: variants.length,
    has_winner: Boolean(winnerItemId || vote),
  });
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
    "List comparisons or open by comparison_id. Pick a letter, rate the set, or clear with null. Vary one axis at a result's seed.",
    {
      result: z.string().min(1).optional(),
      axis: z.string().trim().min(1).max(40).optional(),
      options: z
        .array(z.object({ label: z.string().trim().min(1), prompt: z.string().trim().min(1) }))
        .min(compareVariants.min)
        .max(compareVariants.max)
        .optional(),
      pick: z.string().min(1).nullable().optional(),
      comparison_id: z.string().trim().min(1).optional(),
      cursor: z.number().int().nonnegative().optional(),
      rating: z.enum(["liked", "disliked"]).nullable().optional(),
    },
    async ({ result, axis, options, pick, comparison_id, cursor, rating }, signal) => {
      if (comparison_id) {
        if (
          result ||
          axis ||
          options ||
          cursor !== undefined ||
          (pick !== undefined && rating !== undefined)
        )
          throw new Error("Choose one saved comparison action.");
        const path = `${comparisonPath}/${encodeURIComponent(comparison_id)}`;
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
        return mcpJson({ ...summary(comparison), variants });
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
      const project = chat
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
          variants: options,
        },
        owner,
        { signal },
      );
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
            text: `Queued options ${letter(0)}–${letter(jobs.length - 1)} of ${source}, varying ${axis}, with its seed. Share the comparison link and options, ask the user to pick a letter, and end your turn.\n\n[Compare Side by Side](${compare})\n${lines.join("\n")}\n${scopeMarkdown(links, "image")}`,
          },
        ],
        structuredContent: { compare, links },
      };
    },
  );
}
