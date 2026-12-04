/**
 * MCP's tools for an account's own Studio, beside generation (mcp.ts): its gallery, queue, Dream,
 * people and taste. Each action calls the route the UI calls with the account's own credential,
 * so the route's owner scoping and group features (Dream, People, LoRAs) apply exactly as in
 * the app. Results are named by refs or job ids this MCP owner already holds (from generate,
 * search or queue list).
 */
import { z } from "zod";

import type { Preferences } from "../../shared/account-preferences.ts";
import {
  type Character,
  type ResultContext,
  maxCardDescription,
  maxCardName,
  maxCharacterImages,
  maxContextNotes,
} from "../../shared/characters.ts";
import {
  type ChatNote,
  type DreamResponse,
  dreamMixChoices,
  dreamPairVerdicts,
  dreamPassReasons,
  dreamSeriesLength,
  dreamSet,
} from "../../shared/dream.ts";
import { loadPresetInput, presetParts } from "../../shared/generation-presets.ts";
import { type Accepted, type Inbox, maxDismissReason } from "../../shared/inbox.ts";
import type { MediaItem, ReferenceAsset } from "../../shared/media.ts";
import { resultDisplayTitle, resultMetadataLimits } from "../../shared/result-metadata.ts";
import {
  type Change,
  type Suggestions,
  imageChangeActions,
  reportPromptRequest,
} from "../../shared/suggestions.ts";
import type { Store } from "../domain/store.ts";
import { videoEditKinds } from "../gallery/video-previews.ts";
import { clip } from "./controls.ts";
import { outputIndex } from "./job-tracking.ts";
import { mcpJson } from "./media-replies.ts";
import { registerQueueTool } from "./queue.ts";
import { uploadResultPrefix } from "./reference-uploads.ts";
import type { registerResultTools } from "./results.ts";

type ResultTools = Parameters<typeof registerResultTools>[0];
type ManageTools = Pick<ResultTools, "tool" | "server" | "media" | "resolveOutput"> & {
  owner: string;
  refs: string;
  chat: string;
  resolve(value: string): Promise<string>;
  referenceAsset(value: string, signal: AbortSignal): Promise<string>;
};
type Preset = ReturnType<Store["presets"]>[number];
type GalleryItem = MediaItem & { dream?: { cardContext?: ResultContext } };
type GalleryItems = { items?: GalleryItem[] };
type InboxResponse = Inbox<GalleryItem> & Partial<Pick<Accepted<GalleryItem>, "accepted">>;
type Card = Pick<Character, "id" | "name" | "description"> & {
  references?: Pick<ReferenceAsset, "id">[];
};
type PreferencesResponse = { preferences: Preferences; grants: Record<string, boolean> };
type Lineage = {
  result?: string;
  set?: { id: string; title: string };
  relationship?: "derived" | "version";
  source?: { ref?: string; title: string; link: string };
};

const maxResults = 50;
const maxListed = 25;
const result = z.string().trim().min(1).max(200);
const dreamItemId = z.string().trim().min(1).max(400);
// The account preferences a chat may read and change (account-preferences.ts), beside Keep Recent
// Prompts; it reads saved gallery views, while they, Appearance, Redlib feeds and Civitai bookmarks
// change on the app's own screens.
const chatPreferences = [
  "actionSettings",
  "animateModifiers",
  "galleryWork",
  "loras",
  "tasteAreas",
  "tileCaptions",
  "uncensoredModels",
] as const satisfies readonly (keyof Preferences)[];

/** The person named by `value`: its id, or its name in any case. */
export const findCard = <Card extends Pick<Character, "id" | "name">>(
  cards: readonly Card[],
  value: string,
) => {
  const wanted = value.trim();
  return (
    cards.find((card) => card.id === wanted) ||
    cards.find((card) => card.name.toLowerCase() === wanted.toLowerCase())
  );
};

/**
 * Registers gallery, queue, dream, cards and taste. `tool` is mcp.ts's helper, `media` its McpMedia,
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
}: ManageTools) {
  const api = <Response extends object = Record<string, unknown>>(
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    route: string,
    body: unknown,
    signal: AbortSignal,
  ): Promise<Response> => media.request(method, route, body, owner, { signal });

  tool(
    server,
    "presets",
    "manage presets",
    "Apply previews.",
    {
      action: z.enum(["list", "get", "apply", "create", "update", "delete"]),
      id: z.string().optional(),
      title: z.string().optional(),
      input: z.record(z.string(), z.unknown()).optional(),
      parts: z.array(z.string()).optional(),
      family: z.string().optional(),
    },
    async ({ action, id, title, input, parts, family }, signal) => {
      const base = "/api/user-presets";
      if ((parts !== undefined || family !== undefined) && action !== "create")
        throw new Error("Choose parts or family when creating a preset.");
      if (action === "create") {
        if (!title?.trim() || !input) throw new Error("Pass a title and generation input.");
        if (
          parts &&
          (!parts.length || parts.some((part) => !presetParts.some(({ value }) => value === part)))
        )
          throw new Error(
            `Choose preset parts: ${presetParts.map(({ value }) => value).join(", ")}.`,
          );
        return mcpJson(await api("POST", base, { title, input, parts, family }, signal));
      }
      if (action !== "list" && !id) throw new Error("Pass an ID from presets list.");
      if (action === "update" || action === "delete") {
        const route = `${base}/${encodeURIComponent(id!)}`;
        if (action === "delete") return mcpJson(await api("DELETE", route, {}, signal));
        if (title === undefined && input === undefined) throw new Error("Pass title or input.");
        return mcpJson(await api("PATCH", route, { title, input }, signal));
      }
      const { presets } = await api<{ presets: Preset[] }>("GET", base, undefined, signal);
      if (action === "list")
        return mcpJson({ presets: presets.map(({ input: _input, ...info }) => info) });
      const preset = presets.find((preset) => preset.id === id);
      if (!preset) throw new Error("No personal preset has that ID.");
      if (action === "get") return mcpJson({ preset });
      return mcpJson({ id, input: loadPresetInput(preset, input ?? {}) });
    },
    { destructiveHint: true },
  );

  /** A ref or job id this owner holds, as its job id. */
  const owned = async (value: string) => {
    const id = await resolve(value);
    media.own(owner, id);
    return id;
  };
  /** The account's jobs, as the route listed them, join this conversation's refs. */
  const handles = (ids: (string | undefined)[]) => {
    const jobs = ids.filter((id): id is string => Boolean(id));
    media.adopt(owner, refs, { jobs });
    return Object.fromEntries(jobs.map((id) => [id, media.refOf(id)]));
  };

  tool(
    server,
    "gallery",
    "manage gallery",
    "Jobs select all outputs. Delete removes files.",
    {
      action: z.enum([
        "like",
        "dislike",
        "clear_rating",
        "delete",
        "clear_failed",
        "metadata",
        "lineage",
        "export",
        "inspect",
        "suggestions",
        "fix_prompt",
        "more_image",
        "more_set",
        "save_frame",
        "show_original",
        "show_upscale",
        ...videoEditKinds,
        "review",
        "unreview",
        "mark_viewed",
      ]),
      results: z.array(result).min(1).max(maxResults).optional(),
      output_index: z.number().int().min(0).max(999).optional(),
      frame_ms: z.number().int().nonnegative().optional(),
      issue: z.string().trim().min(1).max(300).optional(),
      template_id: result.optional(),
      mode: z.enum(imageChangeActions).optional(),
      title: z.string().max(resultMetadataLimits.title).optional(),
      notes: z.string().max(resultMetadataLimits.notes).optional(),
    },
    async (
      { action, results, output_index, frame_ms, issue, template_id, mode, title, notes },
      signal,
    ) => {
      if (frame_ms !== undefined && action !== "save_frame")
        throw new Error("frame_ms is for save_frame.");
      if (template_id && (action !== "fix_prompt" || issue))
        throw new Error("Pass template_id to fix_prompt instead of issue.");
      if (mode && !template_id) throw new Error("Choose mode with template_id.");
      if (action === "fix_prompt" && !issue && !template_id)
        throw new Error("Pass the issue to fix or a template_id to preview.");
      if (issue && action !== "fix_prompt" && action !== "dislike")
        throw new Error("issue is for fix_prompt or dislike.");
      if (action === "clear_failed") {
        if (results) throw new Error("clear_failed takes no results.");
        const { cleared = 0 } = await api<{ cleared?: number }>(
          "POST",
          "/api/gallery/errors/clear",
          {},
          signal,
        );
        return mcpJson({ cleared });
      }
      if (!results) throw new Error(`Pass results: the refs or job_ids to ${action}.`);
      const uploads = [...new Set(results.filter((value) => value.startsWith(uploadResultPrefix)))];
      const picks = (
        await Promise.all(
          results
            .filter((value) => !value.startsWith(uploadResultPrefix))
            .map(async (value) => {
              const found: Awaited<ReturnType<ResultTools["resolveOutput"]>>[] = media.setOutputs(
                owner,
                refs,
                value,
              ) || [await resolveOutput(value, signal)];
              if (!found.length) throw new Error(`No available gallery output for "${value}".`);
              for (const { jobId } of found) media.own(owner, jobId);
              return found.map(({ jobId, index }) => ({
                jobId,
                index: index ?? output_index,
                value,
              }));
            }),
        )
      ).flat();
      const ids = [...new Set(picks.map((pick) => pick.jobId))];
      const found: (GalleryItem[] | GalleryItem)[] = await Promise.all([
        ...ids.map(async (id) => {
          const { items = [] } = await api<GalleryItems>(
            "GET",
            `/api/gallery/jobs/${encodeURIComponent(id)}`,
            undefined,
            signal,
          );
          const wanted = picks.filter((pick) => pick.jobId === id);
          const available = items.filter(
            (item) => item.url && (action !== "export" || item.status === "done"),
          );
          const matches = (item: GalleryItem, index?: number) =>
            index === undefined || outputIndex(item) === index;
          const missing = wanted.find(
            ({ index }) => !available.some((item) => matches(item, index)),
          );
          if (missing) throw new Error(`No available gallery output for "${missing.value}".`);
          return available.filter((item) => wanted.some(({ index }) => matches(item, index)));
        }),
        ...uploads.map((value) => media.galleryUpload(owner, value, signal)),
      ]);
      const items = [...new Map(found.flat().map((item) => [item.url, item])).values()];
      const urls = items.map(({ url }) => url);
      media.noteNumbers(items);
      const changed = items.map((item) =>
        item.uploaded
          ? `${uploadResultPrefix}${item.id}`
          : item.jobId && (media.refOf(item.jobId, outputIndex(item)) || item.jobId),
      );
      if (action === "suggestions") {
        const [item] = items;
        if (items.length !== 1 || item.status !== "done")
          throw new Error("Choose one finished result by its number.");
        const { suggestions, resultMenus, reason } = await api<Suggestions<Change>>(
          "POST",
          "/api/suggestions",
          {
            jobId: item.jobId || undefined,
            itemId: item.id,
            surface: "viewer",
            savedOnly: true,
            includeMenus: true,
          },
          signal,
        );
        return mcpJson({
          result: changed[0],
          menus: resultMenus ?? { viewer: suggestions },
          ...(reason ? { reason } : {}),
        });
      }
      if (action === "inspect" || action === "fix_prompt") {
        const [item] = items;
        if (items.length !== 1 || item.type !== "image" || item.status !== "done")
          throw new Error("Choose one finished image by its number.");
        const source = { jobId: item.jobId || undefined, itemId: item.id };
        if (action === "inspect") {
          const found = await api("POST", "/api/suggestions/inspect", source, signal);
          return mcpJson({ ...found, result: changed[0] });
        }
        const { suggestions, reason } = await api<Suggestions<Change>>(
          "POST",
          "/api/suggestions",
          {
            ...source,
            surface: "change",
            ...(template_id
              ? { templateId: template_id, actions: mode ? [mode] : imageChangeActions }
              : { request: reportPromptRequest(issue!), actions: ["recreate"] }),
          },
          signal,
        );
        const proposal = suggestions?.[0];
        if (!proposal?.prompt)
          throw new Error(
            reason ||
              (template_id
                ? "The template couldn't write a prompt."
                : "The assistant couldn't suggest a fix."),
          );
        if (template_id)
          return mcpJson({
            result: changed[0],
            template_id,
            preview: true,
            action: proposal.action,
            prompt: proposal.prompt,
          });
        return mcpJson({ prompt: proposal.prompt, result: changed[0] });
      }
      if (action === "export") {
        const { href } = await api<{ href: string }>(
          "POST",
          "/api/gallery/export",
          { ids: items.map(({ id }) => id) },
          signal,
        );
        return mcpJson({ link: new URL(href, media.publicUrl).href, count: items.length });
      }
      const videoEdit = videoEditKinds.includes(action);
      const chooseUpscale = action === "show_original" || action === "show_upscale";
      if (
        videoEdit ||
        chooseUpscale ||
        ["more_image", "more_set", "save_frame", "review", "unreview", "mark_viewed"].includes(
          action,
        )
      ) {
        if (items.length !== 1 || items[0].status !== "done")
          throw new Error("Choose one finished result by its number.");
        const [item] = items;
        if (chooseUpscale) {
          const { upscaleActive } = await api<{ upscaleActive: boolean }>(
            "POST",
            "/api/upscale/toggle",
            { galleryItemId: item.id, active: action === "show_upscale" },
            signal,
          );
          return mcpJson({ result: changed[0], upscale_active: upscaleActive });
        }
        if (videoEdit) {
          if (item.type !== "video") throw new Error("Choose a video to edit.");
          const { jobId } = await api<{ jobId: string }>(
            "POST",
            "/api/gallery/video-edit",
            { galleryItemId: item.id, kind: action },
            signal,
          );
          media.adopt(owner, refs, { jobs: [jobId] });
          return mcpJson({ job_id: jobId, link: media.pageUrl(owner, jobId) });
        }
        if (action === "save_frame") {
          if (item.type !== "video") throw new Error("Choose a video to save a frame.");
          const { asset, itemId } = await api<{
            asset: Pick<ReferenceAsset, "id">;
            itemId: string;
          }>(
            "POST",
            "/api/gallery/frame",
            {
              galleryItemId: item.id,
              frame: frame_ms ?? "last",
            },
            signal,
          );
          media.adopt(owner, refs, { assets: [asset.id] });
          return mcpJson({
            reference_asset_id: asset.id,
            link: media.itemUrl(owner, itemId),
          });
        }
        if (action === "mark_viewed") {
          await api("POST", `/api/gallery/items/${encodeURIComponent(item.id)}/viewed`, {}, signal);
          return mcpJson({ viewed: true, result: changed[0] });
        }
        if (action === "review" || action === "unreview") {
          const reviewed = action === "review";
          await api(
            "POST",
            `/api/gallery/library-review/${encodeURIComponent(item.id)}`,
            { reviewed },
            signal,
          );
          return mcpJson({ reviewed, result: changed[0] });
        }
        const { jobIds } = await api<{ jobIds: string[] }>(
          "POST",
          "/api/result-sets/more",
          {
            itemId: item.id,
            scope: action === "more_image" ? "image" : "set",
          },
          signal,
        );
        media.adopt(owner, refs, { jobs: jobIds });
        return mcpJson({
          jobs: jobIds.map((job_id) => ({ job_id, link: media.pageUrl(owner, job_id) })),
          note: "Queued. Share the links and end the turn.",
        });
      }
      if (action === "metadata") {
        if (items.length !== 1) throw new Error("Choose one result for its metadata.");
        const path = `/api/gallery/items/${encodeURIComponent(items[0].id)}`;
        const { item } =
          title === undefined && notes === undefined
            ? await api<{ item: GalleryItem }>("GET", path, undefined, signal)
            : await api<{ item: GalleryItem }>(
                "PATCH",
                `${path}/metadata`,
                { title, notes },
                signal,
              );
        const { resultSet } = item;
        const context = resultSet?.context || item.dream?.cardContext;
        return mcpJson({
          number: item.number,
          title: item.resultMetadata?.title ?? "",
          display_title: resultDisplayTitle(item),
          notes: item.resultMetadata?.notes ?? "",
          ...(item.title && { generated_title: item.title }),
          ...(item.source?.title && { source_title: item.source.title }),
          ...(item.caption?.text && { caption: item.caption.text }),
          ...(item.caption?.tags?.length && { tags: item.caption.tags }),
          ...(resultSet?.id && {
            set: { id: resultSet.id, title: resultSet.title, caption: resultSet.caption },
          }),
          ...(context && { context }),
        });
      }
      if (action === "lineage") {
        if (items.length !== 1 || items[0].status !== "done")
          throw new Error("Choose one finished result by its number.");
        const read = async (id: string) =>
          (
            await api<{ item: GalleryItem }>(
              "GET",
              `/api/gallery/items/${encodeURIComponent(id)}`,
              undefined,
              signal,
            )
          ).item;
        const item = await read(items[0].id);
        const lineage: Lineage = { result: changed[0] };
        if (item.resultSet?.id)
          lineage.set = { id: item.resultSet.id, title: item.resultSet.title };
        if (item.parentItemId && item.parentItemId !== item.id) {
          lineage.relationship = item.derived ? "derived" : "version";
          const source = await read(item.parentItemId).catch((error) => {
            if ((error as { status?: number })?.status !== 404) throw error;
          });
          if (!source) return mcpJson({ ...lineage, source_unavailable: true });
          const title = resultDisplayTitle(source);
          if (source.jobId) {
            media.adopt(owner, refs, { jobs: [source.jobId] });
            media.own(owner, source.jobId);
            media.noteNumbers([source]);
            const index = outputIndex(source);
            lineage.source = {
              ref: media.refOf(source.jobId, index) || source.jobId,
              title,
              link: media.pageUrl(owner, source.jobId, index),
            };
          } else lineage.source = { title, link: media.itemUrl(owner, source.id) };
        }
        return mcpJson(lineage);
      }
      if (action === "delete") {
        const { removed = [] } = await api<{ removed?: string[] }>(
          "POST",
          "/api/gallery/delete",
          { ids: urls },
          signal,
        );
        const deleted = new Set(removed);
        return mcpJson({
          deleted: removed.length,
          results: changed.filter((_, index) => deleted.has(urls[index])),
        });
      }
      if (issue && (items.length !== 1 || items[0].status !== "done" || items[0].type !== "image"))
        throw new Error("Choose one finished image to report.");
      const rating = action === "like" ? "liked" : action === "dislike" ? "disliked" : null;
      await api(
        "POST",
        "/api/gallery/favorite",
        {
          ids: urls,
          rating,
          ...(issue && { issue }),
        },
        signal,
      );
      return mcpJson({
        [rating ?? "cleared"]: urls.length,
        results: changed,
      });
    },
    { destructiveHint: true },
  );

  registerQueueTool({
    tool,
    server,
    api,
    chat,
    owned,
    handles,
    pageUrl: (id) => media.pageUrl(owner, id),
  });

  const dreamItem = (item: GalleryItem, named: ReturnType<typeof handles>) => {
    const set = dreamSet(item);
    const ref = item.jobId ? named[item.jobId] : undefined;
    const prompt = item.prompt || item.dream?.prompt;
    return {
      item_id: item.id,
      ...(ref ? { ref } : {}),
      type: item.type,
      ...(item.rating ? { rating: item.rating } : {}),
      ...(prompt ? { prompt: clip(prompt, 120) } : {}),
      ...(item.dream?.pair
        ? {
            pair_id: item.dream.pair.id,
            side: item.dream.pair.side,
            label: item.dream.pair.label,
            ...(item.dream.pair.size && { pair_size: item.dream.pair.size }),
          }
        : {}),
      ...(set ? { set_id: set.id, set_index: set.index } : {}),
      ...(item.jobId ? { link: media.url(owner, item.jobId, outputIndex(item)) } : {}),
    };
  };
  const dreamItems = (items: GalleryItem[]) => {
    const group = (item: GalleryItem) => {
      const pair = item.dream?.pair?.id;
      const set = dreamSet(item);
      return pair ? `pair:${pair}` : set ? `set:${set.id}` : undefined;
    };
    const groups = new Set(items.slice(0, maxListed).map(group).filter(Boolean));
    const shown = items.filter((item, index) => index < maxListed || groups.has(group(item)));
    media.noteNumbers(shown);
    const named = handles([...new Set(shown.map((item) => item.jobId))]);
    return shown.map((item) => dreamItem(item, named));
  };
  const showInbox = ({ proposals = [], accepted }: InboxResponse) => ({
    proposals: proposals.map(({ id, kind, title, why, projectId, change, evidence, drafts }) => ({
      id,
      kind,
      title,
      why,
      ...(projectId ? { project_id: projectId } : {}),
      change,
      evidence: dreamItems(evidence ?? []),
      ...(drafts?.length ? { drafts: dreamItems(drafts) } : {}),
    })),
    ...(accepted ? { accepted } : {}),
  });
  const proposalActions: Partial<Record<string, "accept" | "dismiss" | "undo">> = {
    accept_proposal: "accept",
    dismiss_proposal: "dismiss",
    undo_proposal: "undo",
  };
  tool(
    server,
    "dream",
    "dream",
    "Dream and Inbox. Answer comparisons by letter.",
    {
      action: z.enum([
        "status",
        "keep",
        "discard",
        "super_like",
        "pass",
        "undo",
        "more",
        "variations",
        "answer",
        "answer_set",
        "settings",
        "discarded",
        "inbox",
        "accept_proposal",
        "dismiss_proposal",
        "undo_proposal",
        "clear_inbox",
      ]),
      item_id: dreamItemId.optional(),
      item_ids: z.array(dreamItemId).min(1).max(dreamSeriesLength).optional(),
      pair_id: result.optional(),
      answer: z.enum(dreamPairVerdicts).optional(),
      like: z.boolean().optional(),
      set_id: result.optional(),
      verdict: z.enum(["keep", "discard", "like"]).optional(),
      liked_item_id: dreamItemId.optional(),
      overrides: z.record(dreamItemId, z.enum(["like", "discard"])).optional(),
      previous_rating: z.enum(["liked", "disliked"]).nullable().optional(),
      count: z.number().int().min(1).max(8).default(4),
      // Dream's settings route checks each name and range.
      settings: z
        .record(z.string(), z.union([z.boolean(), z.number(), z.string()]))
        .optional()
        .describe(
          [
            "Settings to change. clipContinuationChance is a whole percentage from 0 to 100.",
            ...Object.entries(dreamMixChoices).map(
              ([key, values]) => `${key} accepts ${values.join(", ")}.`,
            ),
          ].join(" "),
        ),
      proposal_id: result.optional(),
      change: z.record(z.string(), z.unknown()).optional(),
      reason: z
        .string()
        .max(maxDismissReason)
        .optional()
        .describe("Pass: taste, similar, glitch, skip."),
    },
    async (
      {
        action,
        item_id,
        item_ids,
        pair_id,
        answer,
        like,
        set_id,
        verdict,
        liked_item_id,
        overrides,
        previous_rating,
        count,
        settings,
        proposal_id,
        change,
        reason,
      },
      signal,
    ) => {
      const inbox = "/api/dream/inbox";
      if (action === "inbox")
        return mcpJson(showInbox(await api<InboxResponse>("GET", inbox, undefined, signal)));
      if (action === "clear_inbox")
        return mcpJson(
          showInbox(await api<InboxResponse>("POST", `${inbox}/clear`, { reason }, signal)),
        );
      const operation = proposalActions[action];
      if (operation) {
        if (!proposal_id) throw new Error(`Pass proposal_id from dream inbox to ${action}.`);
        const body =
          operation === "accept" ? { change } : operation === "dismiss" ? { reason } : {};
        return mcpJson(
          showInbox(
            await api<InboxResponse>(
              "POST",
              `${inbox}/${encodeURIComponent(proposal_id)}/${operation}`,
              body,
              signal,
            ),
          ),
        );
      }
      const show = (dream: DreamResponse<MediaItem>) => ({
        status: dream.status,
        ...(dream.reason ? { reason: dream.reason } : {}),
        settings: dream.settings,
        ...(dream.locked?.length ? { locked: dream.locked } : {}),
        today: dream.today,
        unseen: (dream.unseen || []).length,
        items: dreamItems(dream.unseen || []),
      });
      if (action === "status")
        return mcpJson(
          show(await api<DreamResponse<MediaItem>>("GET", "/api/dream", undefined, signal)),
        );
      if (action === "discarded") {
        const { items = [] } = await api<GalleryItems>(
          "GET",
          "/api/dream/discarded?limit=25",
          undefined,
          signal,
        );
        return mcpJson({ items: dreamItems(items) });
      }
      if (action === "settings") {
        if (!settings || !Object.keys(settings).length)
          throw new Error("Pass settings: the Dream settings to change.");
        return mcpJson(
          show(await api<DreamResponse<MediaItem>>("PUT", "/api/dream/settings", settings, signal)),
        );
      }
      if (action === "answer") {
        if (!pair_id || !answer)
          throw new Error("Pass pair_id and answer (for example, ac to keep A and C).");
        const { items = [] } = await api<GalleryItems>(
          "POST",
          `/api/dream/pairs/${encodeURIComponent(pair_id)}/answer`,
          { answer, like },
          signal,
        );
        return mcpJson({
          kept: items.filter((item) => item.dream?.state === "kept").map((item) => item.id),
        });
      }
      if (action === "pass" || action === "undo" || action === "answer_set") {
        const ids = item_ids ?? (item_id ? [item_id] : []);
        if (!ids.length) throw new Error(`Pass item_ids from dream status to ${action}.`);
        if (action === "pass") {
          const choice = reason ?? "skip";
          if (!dreamPassReasons.some((reason) => reason === choice))
            throw new Error(`Choose a Pass reason: ${dreamPassReasons.join(", ")}.`);
          return mcpJson(await api("POST", "/api/dream/pass", { ids, reason: choice }, signal));
        }
        if (action === "undo")
          return mcpJson(
            await api(
              "POST",
              "/api/dream/undo",
              { ids, setId: set_id, rating: previous_rating },
              signal,
            ),
          );
        if (!set_id || !verdict)
          throw new Error("Pass set_id and a verdict (keep, discard or like).");
        return mcpJson(
          await api(
            "POST",
            `/api/dream/sets/${encodeURIComponent(set_id)}/answer`,
            { ids, verdict, likedId: liked_item_id, overrides },
            signal,
          ),
        );
      }
      if (!item_id) throw new Error(`Pass item_id from dream status to ${action}.`);
      const route = `/api/dream/${encodeURIComponent(item_id)}/${action === "super_like" ? "super-like" : action}`;
      const done = await api<{ jobId: string }>(
        "POST",
        route,
        action === "variations" ? { count } : {},
        signal,
      );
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

  /** A person's images that still exist, as the route lists them, the primary first. */
  const imageIds = (card: Card) => (card.references || []).map((asset) => asset.id);
  const shownCard = (card: Card) => ({
    id: card.id,
    name: card.name,
    ...(card.description ? { description: card.description } : {}),
    image_ids: imageIds(card),
  });
  tool(
    server,
    "cards",
    "manage people",
    "People: list, create, update, describe (a person's looks from an image) or delete. image_ids: assets or #refs, the first the primary.",
    {
      action: z.enum(["list", "create", "update", "describe", "delete"]),
      id: z.string().trim().min(1).max(200).optional(),
      name: z.string().trim().min(1).max(maxCardName).optional(),
      description: z.string().trim().max(maxCardDescription).optional(),
      image_ids: z.array(z.string().trim().min(1)).max(maxCharacterImages).optional(),
    },
    async ({ action, id, name, description, image_ids: named }, signal) => {
      const list = async () =>
        (await api<{ characters?: Card[] }>("GET", "/api/characters", undefined, signal))
          .characters || [];
      const found = async () => {
        if (!id) throw new Error("Pass the person's id or name from cards list.");
        const card = findCard(await list(), id);
        if (!card) throw new Error(`No person "${id}". Call cards list to see them.`);
        return card;
      };
      if (action === "list") {
        const cards = id ? [await found()] : await list();
        const assets = cards.flatMap(imageIds);
        if (assets.length) media.adopt(owner, refs, { assets });
        return mcpJson(id ? { person: shownCard(cards[0]) } : { people: cards.map(shownCard) });
      }
      if (action === "delete") {
        const card = await found();
        await api("DELETE", `/api/characters/${encodeURIComponent(card.id)}`, undefined, signal);
        return mcpJson({ deleted: card.name });
      }
      const image_ids =
        named && (await Promise.all(named.map((value) => referenceAsset(value, signal))));
      if (action === "describe") {
        if (!image_ids?.length) throw new Error("Pass image_ids to describe.");
        const { description: written } = await api<{ description: string }>(
          "POST",
          "/api/assistant/cards/describe",
          { assetId: image_ids[0] },
          signal,
        );
        return mcpJson({ description: written });
      }
      const current = action === "update" ? await found() : null;
      const saved = await api<{ character: Card }>(
        current ? "PUT" : "POST",
        current ? `/api/characters/${encodeURIComponent(current.id)}` : "/api/characters",
        {
          name: name ?? current?.name,
          description: description ?? current?.description ?? "",
          referenceIds: image_ids ?? (current ? imageIds(current) : []),
        },
        signal,
      );
      return mcpJson({ person: shownCard(saved.character) });
    },
    { destructiveHint: true },
  );

  tool(
    server,
    "taste",
    "taste & lora ratings",
    "Taste, LoRA ratings and Dream notes. Reset keeps preferences; edit replaces each given one.",
    {
      action: z
        .enum(["read", "edit", "reset", "rate_lora", "note", "list_notes", "delete_note"])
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
      preferences: z
        .record(z.string(), z.unknown())
        .optional()
        .describe("prefer, exclusions, favourites, less; null clears."),
    },
    async ({ action, lora, rating, note, note_id, results, preferences }, signal) => {
      if (preferences && action !== "edit") throw new Error("preferences is for edit.");
      if (action === "note") {
        if (!note?.trim()) throw new Error("Write the note.");
        const ids = results ? await Promise.all(results.map(owned)) : undefined;
        const { notes } = await api<{ notes: ChatNote[] }>(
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
        const { notes } = await api<{ notes: ChatNote[] }>(
          "DELETE",
          `/api/dream/notes/${encodeURIComponent(note_id)}`,
          undefined,
          signal,
        );
        return mcpJson({ notes: notes.length });
      }
      if (action === "rate_lora") {
        if (!lora || !rating) throw new Error("Pass lora (its name from models) and rating.");
        const { library = {} } = await api<{ library?: { ratings?: Record<string, string> } }>(
          "POST",
          "/api/loras/library/ops",
          {
            ops: [
              {
                op: "rating",
                name: lora,
                rating: rating === "like" ? "liked" : rating === "dislike" ? "disliked" : null,
              },
            ],
          },
          signal,
        );
        return mcpJson({ lora, rating: library.ratings?.[lora] || "none" });
      }
      if (action === "edit") {
        if (!preferences) throw new Error("Pass preferences to edit.");
        const answer = await api<{ preferences?: Record<string, unknown> }>(
          "PUT",
          "/api/taste",
          { preferences },
          signal,
        );
        return mcpJson({ preferences: answer.preferences ?? {} });
      }
      const answer =
        action === "read"
          ? await api<{ preferences?: { exclusions?: string[] } }>(
              "GET",
              "/api/taste",
              undefined,
              signal,
            )
          : await api<{ preferences?: { exclusions?: string[] } }>(
              "POST",
              "/api/taste/reset",
              {},
              signal,
            );
      return mcpJson({ exclusions: answer.preferences?.exclusions ?? [] });
    },
  );

  tool(
    server,
    "preferences",
    "preferences",
    "Read or change Settings › Preferences on request.",
    {
      changes: z.record(z.string(), z.unknown()).optional().describe("Omit to read."),
    },
    async ({ changes }, signal) => {
      const { keepRecentPrompts, ...rest } = changes || {};
      const other = Object.keys(rest).find(
        (key) => !chatPreferences.some((choice) => choice === key),
      );
      if (other) throw new Error(`Change only keepRecentPrompts, ${chatPreferences.join(", ")}.`);
      if (keepRecentPrompts !== undefined && typeof keepRecentPrompts !== "boolean")
        throw new Error("keepRecentPrompts is true or false.");
      // Off forgets the prompts the account hasn't liked, as the Settings switch does.
      const prompts =
        keepRecentPrompts === undefined
          ? await api<{ enabled: boolean }>("GET", "/api/prompts", undefined, signal)
          : await api<{ enabled: boolean }>(
              "POST",
              "/api/prompts/enabled",
              { enabled: keepRecentPrompts },
              signal,
            );
      const answer = Object.keys(rest).length
        ? await api<PreferencesResponse>("PATCH", "/api/preferences", rest, signal)
        : await api<PreferencesResponse>("GET", "/api/preferences", undefined, signal);
      return mcpJson({
        preferences: {
          ...Object.fromEntries(
            chatPreferences.flatMap((key) =>
              answer.preferences[key] === undefined ? [] : [[key, answer.preferences[key]]],
            ),
          ),
          keepRecentPrompts: prompts.enabled,
        },
        galleryViews: (answer.preferences.galleryViews || []).map(({ name, search, sort }) => ({
          name,
          ...(search ? { search } : {}),
          sort,
        })),
        grants: answer.grants,
      });
    },
    { destructiveHint: false },
  );
}
