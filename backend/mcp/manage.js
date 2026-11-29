/**
 * MCP's tools for an account's own Studio, beside generation (mcp.js): its gallery, queue, Dream,
 * cards and taste. Each action calls the route the UI calls with the account's own credential,
 * so the route's owner scoping and group features (Dream, Characters, LoRAs) apply exactly as in
 * the app. Results are named by refs or job ids this MCP owner already holds (from generate,
 * search or queue list).
 */
import { z } from "zod";

import {
  cardKinds,
  characterTraits,
  maxCardDescription,
  maxCardName,
  maxCharacterImages,
  maxContextNotes,
} from "../../shared/characters.ts";
import { letter } from "../../shared/compare.ts";
import { dreamPairAnswers } from "../../shared/dream.ts";
import { terminalStatuses } from "../../shared/queue.ts";
import { resultMetadataLimits } from "../../shared/result-metadata.ts";
import { mcpJson, outputIndex, scopeMarkdown } from "./media.js";

const maxResults = 50;
const maxListed = 25;
const result = z.string().trim().min(1).max(200);
const short = (value, max = 120) => {
  const flat = String(value || "")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** The card named by `value`: its id, or its name in any case. */
export const findCard = (cards, value) => {
  const wanted = value.trim();
  return (
    cards.find((card) => card.id === wanted) ||
    cards.find((card) => card.name.toLowerCase() === wanted.toLowerCase())
  );
};

/**
 * Registers gallery, queue, dream, cards and taste. `tool` is mcp.js's helper, `media` its McpMedia,
 * `refs` the conversation's result scope, `chat` its conversation id ("" when the client sends
 * none), `resolve(value)` resolves a ref into its job id and `referenceAsset(value)` a result's
 * number or letter, or an asset id, into a reference asset id.
 */
export function registerManageTools({
  tool,
  server,
  media,
  owner,
  refs,
  chat,
  resolve,
  resolveOutput,
  referenceAsset,
}) {
  const api = (method, route, body, signal) =>
    media.request(method, route, body, owner, { signal });
  /** A ref or job id this owner holds, as its job id. */
  const owned = async (value) => {
    const id = await resolve(value);
    media.own(owner, id);
    return id;
  };
  /** The account's jobs, as the route listed them, join this conversation's refs. */
  const handles = (ids) => {
    media.adopt(owner, refs, { jobs: ids.filter(Boolean) });
    return Object.fromEntries(ids.filter(Boolean).map((id) => [id, media.refOf(id)]));
  };

  tool(
    server,
    "gallery",
    "manage gallery",
    "Manage owned gallery results. Dislike hides. Delete removes files. Metadata reads or updates one result's title and notes. Empty text clears a field. A job selects all outputs unless given output_index.",
    {
      action: z.enum(["like", "dislike", "clear_rating", "delete", "clear_failed", "metadata"]),
      results: z.array(result).min(1).max(maxResults).optional(),
      output_index: z.number().int().min(0).max(999).optional(),
      title: z.string().max(resultMetadataLimits.title).optional(),
      notes: z.string().max(resultMetadataLimits.notes).optional(),
    },
    async ({ action, results, output_index, title, notes }, signal) => {
      if (action === "clear_failed") {
        if (results) throw new Error("clear_failed takes no results.");
        const { cleared = 0 } = await api("POST", "/api/gallery/errors/clear", {}, signal);
        return mcpJson({ cleared });
      }
      if (!results) throw new Error(`Pass results: the refs or job_ids to ${action}.`);
      const picks = (
        await Promise.all(
          results.map(async (value) => {
            const found = media.setOutputs(owner, refs, value) || [
              await resolveOutput(value, signal),
            ];
            for (const { jobId } of found) media.own(owner, jobId);
            return found.map(({ jobId, index }) => ({
              jobId,
              index: index ?? output_index,
            }));
          }),
        )
      ).flat();
      const ids = [...new Set(picks.map((pick) => pick.jobId))];
      const urls = [];
      for (const id of ids) {
        const { items = [] } = await api(
          "GET",
          `/api/gallery/jobs/${encodeURIComponent(id)}`,
          undefined,
          signal,
        );
        const wanted = picks.filter((pick) => pick.jobId === id).map((pick) => pick.index);
        for (const item of items)
          if (
            item.url &&
            (wanted.includes(undefined) || wanted.includes(outputIndex(item))) &&
            !urls.includes(item.url)
          )
            urls.push(item.url);
      }
      if (!urls.length) throw new Error("None of these results has that output in the gallery.");
      const changed = ids.map((id) => media.refOf(id) || id);
      if (action === "metadata") {
        if (urls.length !== 1) throw new Error("Choose one result for its title or notes.");
        const path = `/api/gallery/items/${encodeURIComponent(urls[0])}`;
        const { item } =
          title === undefined && notes === undefined
            ? await api("GET", path, undefined, signal)
            : await api("PATCH", `${path}/metadata`, { title, notes }, signal);
        return mcpJson({
          number: item.number,
          title: item.resultMetadata?.title ?? "",
          notes: item.resultMetadata?.notes ?? "",
        });
      }
      if (action === "delete") {
        const { removed = [] } = await api("POST", "/api/gallery/delete", { ids: urls }, signal);
        return mcpJson({ deleted: removed.length, results: changed });
      }
      await api(
        "POST",
        "/api/gallery/favorite",
        { ids: urls, rating: { like: "liked", dislike: "disliked" }[action] ?? null },
        signal,
      );
      return mcpJson({
        [{ like: "liked", dislike: "disliked" }[action] ?? "cleared"]: urls.length,
        results: changed,
      });
    },
    { destructiveHint: true },
  );

  tool(
    server,
    "queue",
    "manage queue",
    "Manage queued work. Pause holds new work. cancel_all applies to this chat unless the user asks for account scope. Retry, clear and move take job_id. Move to position 0 goes next.",
    {
      action: z.enum([
        "list",
        "pause",
        "resume",
        "cancel_all",
        "clear_failed",
        "retry",
        "clear",
        "move",
      ]),
      job_id: result.optional(),
      position: z.number().int().min(0).max(999).optional(),
      scope: z.enum(["chat", "account"]).optional(),
    },
    async ({ action, job_id, position, scope }, signal) => {
      const single = ["retry", "clear", "move"].includes(action);
      if (single !== Boolean(job_id))
        throw new Error(
          single ? `Pass job_id: the job to ${action}.` : `${action} takes no job_id.`,
        );
      if ((action === "move") !== (position !== undefined))
        throw new Error(action === "move" ? "Pass position: 0 is next." : "position is for move.");
      if (scope && action !== "cancel_all") throw new Error("scope is for cancel_all.");
      if (action === "list") {
        const { jobs = [], paused = {} } = await api("GET", "/api/queue", undefined, signal);
        const listed = jobs.filter(
          (job) => !terminalStatuses.has(job.status) || job.status === "failed",
        );
        const named = handles(listed.map((job) => job.id));
        return mcpJson({
          paused: Boolean(paused.mine),
          ...(paused.all ? { paused_by_administrator: true } : {}),
          total: listed.length,
          jobs: listed.slice(0, maxListed).map((job) => ({
            ...(named[job.id] ? { ref: named[job.id] } : {}),
            job_id: job.id,
            status: job.status,
            ...(job.reason ? { reason: short(job.reason, 200) } : {}),
            kind: job.input?.kind || "image",
            ...(job.input?.prompt ? { prompt: short(job.input.prompt) } : {}),
            created_at: job.createdAt,
          })),
        });
      }
      if (action === "cancel_all") {
        const account = scope === "account";
        if (!account && !chat)
          throw new Error(
            'This chat sends no conversation id, so its own work can\'t be told apart. Pass scope "account" only if the user wants all their unfinished work stopped.',
          );
        const answer = await api(
          "POST",
          "/api/queue/cancel-all",
          account ? {} : { conversationId: chat },
          signal,
        );
        return mcpJson({
          scope: account ? "account" : "chat",
          cancelled: (answer.outcomes || []).filter(
            (outcome) =>
              !outcome.error && (outcome.job?.status === "cancelled" || outcome.cancelRequested),
          ).length,
          ...(answer.outcomes?.some((outcome) => outcome.error)
            ? { note: "Some jobs could not confirm their cancel; check queue list." }
            : {}),
        });
      }
      if (!single) {
        const route = action === "clear_failed" ? "clear-failed" : action;
        const answer = await api("POST", `/api/queue/${route}`, {}, signal);
        return mcpJson({ [action]: true, ...answer });
      }
      const id = await owned(job_id);
      const route = `/api/queue/${encodeURIComponent(id)}/${action}`;
      const answer = await api("POST", route, action === "move" ? { to: position } : {}, signal);
      if (action !== "retry") return mcpJson({ job_id: id, [action]: true });
      const retried = answer.job?.id || id;
      const ref = handles([retried])[retried];
      return mcpJson({
        job_id: retried,
        ...(ref ? { ref } : {}),
        link: media.pageUrl(owner, retried),
        status: answer.job?.status || "queued",
      });
    },
    { destructiveHint: true },
  );

  const dreamItem = (item, named) => ({
    item_id: item.id,
    ...(named[item.jobId] ? { ref: named[item.jobId] } : {}),
    type: item.type,
    ...(item.prompt || item.dream?.prompt
      ? { prompt: short(item.prompt || item.dream.prompt) }
      : {}),
    ...(item.dream?.pair
      ? {
          pair_id: item.dream.pair.id,
          side: item.dream.pair.side,
          label: item.dream.pair.label,
          ...(item.dream.pair.size && { pair_size: item.dream.pair.size }),
        }
      : {}),
    ...(item.jobId ? { link: media.url(owner, item.jobId, item.index || 0) } : {}),
  });
  const dreamItems = (items) => {
    const pairs = new Set(items.slice(0, maxListed).flatMap((item) => item.dream?.pair?.id ?? []));
    const shown = items.filter(
      (item, index) => index < maxListed || pairs.has(item.dream?.pair?.id),
    );
    media.noteNumbers(shown);
    const named = handles([...new Set(shown.map((item) => item.jobId))]);
    return shown.map((item) => dreamItem(item, named));
  };
  tool(
    server,
    "dream",
    "dream",
    "Review and configure Dream. Status shows settings, counts and unseen results. Keep, discard, more and variations take item_id. More keeps and steers. Answer takes pair_id and a, b, c, both or neither.",
    {
      action: z.enum([
        "status",
        "keep",
        "discard",
        "more",
        "variations",
        "answer",
        "settings",
        "discarded",
      ]),
      item_id: z.string().trim().min(1).max(400).optional(),
      pair_id: z.string().trim().min(1).max(200).optional(),
      answer: z.enum(dreamPairAnswers).optional(),
      count: z.number().int().min(1).max(8).default(4),
      // Dream's settings route checks each name and range.
      settings: z.record(z.string(), z.union([z.boolean(), z.number()])).optional(),
    },
    async ({ action, item_id, pair_id, answer, count, settings }, signal) => {
      const show = (dream) => ({
        status: dream.status,
        ...(dream.reason ? { reason: dream.reason } : {}),
        settings: dream.settings,
        ...(dream.locked?.length ? { locked: dream.locked } : {}),
        today: dream.today,
        uncensored_available: Boolean(dream.uncensoredAvailable),
        unseen: (dream.unseen || []).length,
        items: dreamItems(dream.unseen || []),
      });
      if (action === "status")
        return mcpJson(show(await api("GET", "/api/dream", undefined, signal)));
      if (action === "discarded") {
        const { items = [] } = await api("GET", "/api/dream/discarded?limit=25", undefined, signal);
        return mcpJson({ items: dreamItems(items) });
      }
      if (action === "settings") {
        if (!settings || !Object.keys(settings).length)
          throw new Error("Pass settings: the Dream settings to change.");
        return mcpJson(show(await api("PUT", "/api/dream/settings", settings, signal)));
      }
      if (action === "answer") {
        if (!pair_id || !answer)
          throw new Error("Pass pair_id and answer (a, b, c, both or neither).");
        const { items = [] } = await api(
          "POST",
          `/api/dream/pairs/${encodeURIComponent(pair_id)}/answer`,
          { answer },
          signal,
        );
        return mcpJson({
          kept: items.filter((item) => item.dream?.state === "kept").map((item) => item.id),
        });
      }
      if (!item_id) throw new Error(`Pass item_id from dream status to ${action}.`);
      const route = `/api/dream/${encodeURIComponent(item_id)}/${action}`;
      const done = await api("POST", route, action === "variations" ? { count } : {}, signal);
      if (action !== "variations")
        return mcpJson({ item_id, [action === "more" ? "kept" : action]: true });
      const ref = handles([done.jobId])[done.jobId];
      return mcpJson({
        item_id,
        kept: true,
        job_id: done.jobId,
        ...(ref ? { ref } : {}),
        link: media.pageUrl(owner, done.jobId),
      });
    },
  );

  /** A card's images that still exist, as the route lists them. */
  const imageIds = (card) => (card.references || []).map((asset) => asset.id);
  const story = (card) =>
    Object.fromEntries(
      ["age", ...characterTraits].filter((key) => card[key]).map((key) => [key, card[key]]),
    );
  const shownCard = (card) => ({
    id: card.id,
    name: card.name,
    ...(card.description ? { description: card.description } : {}),
    ...story(card),
    image_ids: imageIds(card),
    ...(card.portrait ? { portrait: card.portrait.status } : {}),
    ...(card.candidates ? { candidates: `${media.publicUrl}/compare/${card.candidates}` } : {}),
  });
  tool(
    server,
    "cards",
    "manage cards",
    "The user's character, outfit and scene cards. list (one with id); create/update (id or name): name, description, image_ids (asset ids or result numbers, clearest first; character 1–4, else 0–1), age, story. describe: from an image; improve: rewrite description; rate: 1–5. references: queue lettered candidates; variants pick adds one.",
    {
      action: z.enum(["list", "create", "update", "describe", "improve", "rate", "references"]),
      kind: z.enum(Object.keys(cardKinds)),
      id: z.string().trim().min(1).max(200).optional(),
      name: z.string().trim().min(1).max(maxCardName).optional(),
      description: z.string().trim().max(maxCardDescription).optional(),
      image_ids: z.array(z.string().trim().min(1).max(200)).max(maxCharacterImages).optional(),
      // A character's own; lengths and the age's range are checked where it is saved (cards.js).
      age: z.number().int().optional(),
      ...Object.fromEntries(characterTraits.map((key) => [key, z.string().optional()])),
    },
    async ({ action, kind, id, name, description, image_ids: named, ...traits }, signal) => {
      const noun = cardKinds[kind].name;
      const list = async () => (await api("GET", `/api/${kind}`, undefined, signal))[kind] || [];
      if (action === "list") {
        if (!id) return mcpJson({ [kind]: (await list()).map(shownCard) });
        const card = findCard(await list(), id);
        if (!card) throw new Error(`No ${noun} "${id}". Call cards list to see them.`);
        return mcpJson({ [noun]: shownCard(card) });
      }
      if (action === "improve") {
        const card = id ? findCard(await list(), id) : null;
        const draft = description ?? card?.description;
        if (!draft) throw new Error("Pass description, or id of a described card, to improve.");
        const { description: improved } = await api(
          "POST",
          "/api/assistant/cards/improve",
          { kind, name: name ?? card?.name ?? "", description: draft },
          signal,
        );
        return mcpJson({ description: improved });
      }
      const image_ids =
        named && (await Promise.all(named.map((value) => referenceAsset(value, signal))));
      if (action === "describe" || action === "rate") {
        if (!image_ids?.length) throw new Error(`Pass image_ids to ${action}.`);
        if (action === "describe") {
          const { description: written } = await api(
            "POST",
            "/api/assistant/cards/describe",
            { kind, assetId: image_ids[0] },
            signal,
          );
          return mcpJson({ description: written });
        }
        const { ratings = [] } = await api(
          "POST",
          "/api/assistant/cards/rate",
          { kind, assetIds: image_ids },
          signal,
        );
        return mcpJson({
          ratings: ratings.map((item, index) => ({ image_id: image_ids[index], ...item })),
        });
      }
      let current = null;
      if (action === "update" || (action === "references" && id)) {
        if (!id) throw new Error(`Pass id: the ${noun}'s id or name from list.`);
        current = findCard(await list(), id);
        if (!current) throw new Error(`No ${noun} "${id}". Call cards list to see them.`);
      }
      const fields = {
        name: name ?? current?.name,
        description: description ?? current?.description ?? "",
        ...(current ? story(current) : {}),
        ...(kind === "characters" ? traits : {}),
        referenceIds: image_ids ?? (current ? imageIds(current) : []),
      };
      if (action === "references") {
        const { profile } = await media.choose(owner, { kind: "image" });
        const made = await api(
          "POST",
          `/api/${kind}/references`,
          {
            ...fields,
            ...(current ? { id: current.id } : {}),
            profileId: profile.id,
            ...(chat ? { chat: { conversationId: chat } } : {}),
          },
          signal,
        );
        const { comparison } = made;
        const jobs = comparison.variants.map(({ jobId }) => jobId);
        media.adopt(owner, refs, { jobs });
        media.noteNumbers(comparison.variants.map((variant) => variant.item).filter(Boolean));
        media.offer(owner, refs, comparison.id, jobs);
        const link = `${media.publicUrl}/compare/${encodeURIComponent(comparison.id)}`;
        const lines = jobs.map(
          (jobId, index) =>
            `[${letter(index)}](${media.pageUrl(owner, jobId)}) ${media.refOf(jobId) || ""}`,
        );
        return {
          content: [
            {
              type: "text",
              text: `Saved ${made[noun].name} and queued ${jobs.length} reference candidates on ${profile.label || profile.id}. Share the comparison link, ask the user to pick a letter (variants pick adds it to the card's images, or cards update image_ids sets them), and end your turn.\n\n[Compare Side by Side](${link})\n${lines.join("\n")}\n${scopeMarkdown(media.scopeLinks(owner, "image", jobs, chat), "image")}`,
            },
          ],
          structuredContent: { [noun]: shownCard(made[noun]), compare: link },
        };
      }
      const saved = await api(
        current ? "PUT" : "POST",
        current ? `/api/${kind}/${encodeURIComponent(current.id)}` : `/api/${kind}`,
        fields,
        signal,
      );
      return mcpJson({ [noun]: shownCard(saved[noun]) });
    },
  );

  tool(
    server,
    "taste",
    "taste & lora ratings",
    "Read exclusions, relearn taste from ratings or rate a LoRA. Reset keeps preferences and exclusions. Save a Dream note with optional results. Use list_notes, then delete_note with note_id.",
    {
      action: z
        .enum(["read", "reset", "rate_lora", "note", "list_notes", "delete_note"])
        .default("read"),
      lora: z.string().trim().min(1).max(400).optional(),
      rating: z.enum(["like", "dislike", "none"]).optional(),
      note: z.string().max(maxContextNotes).optional(),
      note_id: z
        .string()
        .regex(/^[\w-]+$/)
        .max(100)
        .optional(),
      results: z.array(result).min(1).max(30).optional(),
    },
    async ({ action, lora, rating, note, note_id, results }, signal) => {
      if (action === "note") {
        if (!note?.trim()) throw new Error("Write the note.");
        const ids = results ? await Promise.all(results.map(owned)) : undefined;
        const { notes } = await api(
          "POST",
          "/api/dream/notes",
          { text: note, chat, ...(ids && { results: [...new Set(ids)] }) },
          signal,
        );
        return mcpJson({ saved: notes[0].text, notes: notes.length });
      }
      if (action === "list_notes")
        return mcpJson(await api("GET", "/api/dream/notes", undefined, signal));
      if (action === "delete_note") {
        if (!note_id) throw new Error("Pass note_id from list_notes.");
        const { notes } = await api(
          "DELETE",
          `/api/dream/notes/${encodeURIComponent(note_id)}`,
          undefined,
          signal,
        );
        return mcpJson({ notes: notes.length });
      }
      if (action === "rate_lora") {
        if (!lora || !rating) throw new Error("Pass lora (its name from models) and rating.");
        const { library = {} } = await api(
          "POST",
          "/api/loras/library/ops",
          {
            ops: [
              {
                op: "rating",
                name: lora,
                rating: { like: "liked", dislike: "disliked" }[rating] ?? null,
              },
            ],
          },
          signal,
        );
        return mcpJson({ lora, rating: library.ratings?.[lora] || "none" });
      }
      const answer =
        action === "read"
          ? await api("GET", "/api/taste", undefined, signal)
          : await api("POST", "/api/taste/reset", {}, signal);
      return mcpJson({ exclusions: answer.preferences?.exclusions ?? [] });
    },
  );
}
