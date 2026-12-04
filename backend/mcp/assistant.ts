// The prompt assistant's MCP tools: rewrite_prompt, suggest_negative and suggest_loras. Each one calls
// Studio's own /api/assistant routes with the account's credential, so the chat and the composer
// share one engine and one set of rules (Prompt Assistant, Uncensored Models for Uncensored, LoRAs, the
// account's profiles). What the chat used is remembered for six hours, in studio.sqlite (the
// mcp-assistant document, beside MCP's ownership), so a generate with that prompt records it on the
// result (`assistant`, source "chat") for Details and Recreate, even across a restart.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { maxContextNotes } from "../../shared/characters.ts";
import { maxPromptCharacters } from "../../shared/queue.ts";
import { readRuntimeDocument, writeRuntimeDocument } from "../persistence/runtime.ts";
import { promptStyleStore } from "../prompting/prompt-styles.ts";
import { logger } from "../runtime/crash-log.ts";
import { mcpJson } from "./media-replies.ts";
import type { McpMedia } from "./media.ts";

export const templateCataloguePath = "/api/assistant?templates=1";

const maxRemembered = 512;
const rememberMs = 6 * 60 * 60 * 1000;
const maxReferences = 4;
const key = (owner: string, prompt: unknown) =>
  JSON.stringify([
    owner || "",
    String(prompt || "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase(),
  ]);

type Rewrite = { preset: string; model?: string };
type Suggestions = { names: string[] };
type Dated<T> = T & { at: number };
type AssistantHistory = {
  rewrites?: [string, Dated<Rewrite>][];
  suggested?: [string, Dated<Suggestions>][];
};
type RewriteResponse = Rewrite & {
  prompt: string;
  source?: string;
  reason?: string;
  referencesRead?: boolean;
};

/**
 * What each owner's chat recently had written or suggested, for the generation record. With
 * `dataDir`, it is kept in its database (owners are account ids or MCP's keyed hashes; prompts are
 * already in the results).
 */
export function createChatAssistantMemory({ now = Date.now, dataDir = "", log = logger } = {}) {
  const rewrites = new Map<string, Dated<Rewrite>>();
  const suggested = new Map<string, Dated<Suggestions>>();
  const fresh = <T extends { at: number }>(entry: T | undefined) =>
    entry && now() - entry.at < rememberMs ? entry : null;
  if (dataDir) {
    try {
      const saved = readRuntimeDocument(dataDir, "mcp-assistant") as AssistantHistory | undefined;
      const restore = <T extends { at: number }>(map: Map<string, T>, entries?: [string, T][]) => {
        for (const [id, value] of Array.isArray(entries) ? entries.slice(-maxRemembered) : [])
          if (typeof id === "string" && fresh(value)) map.set(id, value);
      };
      restore(rewrites, saved?.rewrites);
      restore(suggested, saved?.suggested);
    } catch (error) {
      log.warn?.(
        `The chat assistant records couldn't be read; starting afresh: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  const save = () => {
    if (!dataDir) return;
    try {
      writeRuntimeDocument(dataDir, "mcp-assistant", {
        version: 1,
        rewrites: [...rewrites].filter(([, value]) => fresh(value)),
        suggested: [...suggested].filter(([, value]) => fresh(value)),
      });
    } catch (error) {
      log.warn?.(
        `The chat assistant records couldn't be saved: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };
  const keep = <T extends object>(map: Map<string, Dated<T>>, id: string, value: T) => {
    map.delete(id);
    if (map.size >= maxRemembered) map.delete(map.keys().next().value!);
    map.set(id, { ...value, at: now() });
    save();
  };
  return {
    rewrote(owner: string, prompt: string, { preset, model }: Rewrite) {
      keep(rewrites, key(owner, prompt), { preset, ...(model ? { model } : {}) });
    },
    suggested(owner: string, names: readonly string[]) {
      keep(suggested, owner || "", {
        names: [...new Set([...(fresh(suggested.get(owner || ""))?.names || []), ...names])].slice(
          -32,
        ),
      });
    },
    /** The `assistant` record for a run of these prompts with this stack, or null when the chat wrote none of them. */
    record(
      owner: string,
      prompts: readonly string[] = [],
      loras: readonly ({ name?: string } | null)[] = [],
    ) {
      const written = prompts
        .map((prompt) => fresh(rewrites.get(key(owner, prompt))))
        .find(Boolean);
      if (!written) return null;
      const offered = new Set(fresh(suggested.get(owner || ""))?.names || []);
      const chosen = loras.flatMap((item) =>
        item?.name && offered.has(item.name) ? [item.name] : [],
      );
      return {
        preset: written.preset,
        ...(written.model ? { model: written.model } : {}),
        source: "chat",
        ...(chosen.length ? { lorasSuggested: [...new Set(chosen)] } : {}),
      };
    },
  };
}

/**
 * Registers the three tools. `tool` is mcp.ts's registration helper, `profileOf(name)` resolves a
 * profile id or name the way generate does, and `memory` is createChatAssistantMemory's.
 */
export function registerAssistantTools({
  tool,
  server,
  media,
  owner,
  profileOf,
  memory,
}: {
  tool<S extends z.ZodRawShape>(
    server: McpServer,
    name: string,
    title: string,
    description: string,
    input: S,
    action: (
      args: z.output<z.ZodObject<S>>,
      signal: AbortSignal,
    ) => Promise<ReturnType<typeof mcpJson>>,
    annotations: { readOnlyHint: boolean },
  ): unknown;
  server: McpServer;
  media: McpMedia;
  owner: string;
  profileOf(value: string): Promise<{ id: string }>;
  memory: ReturnType<typeof createChatAssistantMemory>;
}) {
  // Library › Templates' enabled styles. Custom is the UI's free-text instruction; the chat
  // restyles with its own words instead.
  const templateIds = () =>
    promptStyleStore()
      .usable("improve")
      .filter((style) => !style.custom)
      .map((style) => style.id);
  const prompt = z.string().trim().min(1).max(maxPromptCharacters);
  const profileId = z.string().min(1).describe("Model ID or name.");
  const ask = <T>(route: string, body: unknown, signal: AbortSignal): Promise<T> =>
    media.request("POST", `/api/assistant/${route}`, body, owner, { signal });
  /** A reference the account uploaded, as the data URL the assistant reads (a vision model only). */
  const reference = async (value: string, signal: AbortSignal) => {
    const id = media.uploads.resolve(value);
    media.own(owner, id, "assets");
    const { content, mime } = await media.callMedia(
      "GET",
      `/api/reference-assets/${encodeURIComponent(id)}/media`,
      undefined,
      owner,
      { signal },
    );
    return `data:${mime};base64,${content.toString("base64")}`;
  };

  tool(
    server,
    "rewrite_prompt",
    "rewrite prompt",
    "Rewrite on request. template is a template id from models (templates: true); left out, the model's guide rewrites it. Show the draft before generation.",
    {
      prompt,
      profile_id: profileId,
      // A free string checked here against the current list, which administrators edit.
      template: z
        .string()
        .trim()
        .toLowerCase()
        .optional()
        .superRefine((value, context) => {
          if (value !== undefined && !templateIds().includes(value))
            context.addIssue({ code: "custom", message: `Use one of ${templateIds().join(", ")}` });
        }),
      reference_asset_ids: z.array(z.string().min(1)).max(maxReferences).optional(),
      context: z.string().trim().max(maxContextNotes).optional(),
    },
    async ({ prompt: text, profile_id, template, reference_asset_ids = [], context }, signal) => {
      const profile = await profileOf(profile_id);
      const references = await Promise.all(reference_asset_ids.map((id) => reference(id, signal)));
      const written = await ask<RewriteResponse>(
        "rewrite",
        {
          profileId: profile.id,
          prompt: text,
          preset: template,
          references,
          ...(context ? { context } : {}),
        },
        signal,
      );
      if (written.source === "fallback")
        return mcpJson({
          prompt: text,
          template: written.preset,
          unchanged: true,
          reason: `The assistant couldn't rewrite it (${written.reason || "unavailable"}); the prompt is unchanged.`,
        });
      memory.rewrote(owner, written.prompt, { preset: written.preset, model: written.model });
      return mcpJson({
        prompt: written.prompt,
        template: written.preset,
        model: written.model,
        profile_id: profile.id,
        ...(references.length ? { references_read: Boolean(written.referencesRead) } : {}),
      });
    },
    { readOnlyHint: true },
  );

  tool(
    server,
    "suggest_negative",
    "suggest negative",
    "Write negatives on request. If unused, omit negative_prompt.",
    {
      prompt,
      profile_id: profileId,
    },
    async ({ prompt: text, profile_id }, signal) => {
      const profile = await profileOf(profile_id);
      const written = await ask<{ unused?: boolean; negative?: string }>(
        "negative",
        { profileId: profile.id, prompt: text },
        signal,
      );
      return mcpJson(written.unused ? { unused: true } : { negative: written.negative });
    },
    { readOnlyHint: true },
  );

  tool(
    server,
    "suggest_loras",
    "suggest loras",
    "Suggest compatible LoRAs on request. Pass chosen loras to generate. Studio adds triggers.",
    {
      prompt,
      profile_id: profileId,
      negative_prompt: z.string().max(maxPromptCharacters).optional(),
    },
    async ({ prompt: text, profile_id, negative_prompt }, signal) => {
      const profile = await profileOf(profile_id);
      const { loras = [] } = await ask<{
        loras?: {
          name: string;
          title?: string;
          strength?: number;
          triggers?: string[];
          reason?: string;
        }[];
      }>("loras", { profileId: profile.id, prompt: text, negative: negative_prompt }, signal);
      memory.suggested(
        owner,
        loras.map((item) => item.name),
      );
      return mcpJson({
        profile_id: profile.id,
        loras: loras.map(({ name, title, strength, triggers, reason }) => ({
          name,
          title,
          strength,
          triggers,
          reason,
        })),
      });
    },
    { readOnlyHint: true },
  );
}
