// A chat's project (domain/projects.ts): the project tool, and how generate keeps to its brief and constraints.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import type { MediaItem, MediaKind } from "../../shared/media.ts";
import {
  type Project,
  type ProjectContent,
  briefSummary,
  fitProjectInput,
  projectNameKey,
  projectRangeInputs,
} from "../../shared/projects.ts";
import { resolutionSize, snapDimension } from "../../shared/resolution.ts";
import { placeholderTitle } from "../../shared/titles.ts";
import { type AccountIdentity, recordBelongsToAccount } from "../account/account-ownership.ts";
import { directRoute } from "../domain/direct-route.ts";
import { explicitExclusions, mentionsMotif } from "../domain/dream-concepts.ts";
import type { ModelProfile } from "../model/models.ts";
import { readRuntimeDocument, writeRuntimeDocument } from "../persistence/runtime.ts";
import { templateCataloguePath } from "./assistant.ts";
import { maxJobsPerCall } from "./controls.ts";
import { outputIndex } from "./job-tracking.ts";
import { mcpJson } from "./media-replies.ts";
import type { McpMedia } from "./media.ts";
import { localUnlessAsked, mcpTiers, profilesForTier } from "./tiers.ts";

type Tier = (typeof mcpTiers)[number];
type ChatChoices = Partial<Record<MediaKind, { profile_id?: string; tier?: Tier }>> & {
  count?: number;
  loras?: false;
  references?: { ids: string[]; at: number };
  setName?: string;
};
type StoredChoices = ChatChoices & { at: number };
type GenerateChoices = {
  character?: string[];
  count?: number;
  each_profile?: unknown;
  kind?: MediaKind;
  loras?: unknown[];
  profile_id?: string;
  profile_ids?: string[];
  prompts?: string[];
  reference_asset_ids?: string[];
  request?: string;
  tier?: Tier;
  title?: string;
};
type ProjectInput = Record<string, unknown> & {
  aspect?: string;
  resolution?: string;
  loras?: unknown[];
};
type ReuseInput = Record<string, unknown> & {
  width: number;
  height: number;
  resolution?: string;
  loras: { name: string }[];
};
type ProjectProfile = Pick<ModelProfile, "id" | "label" | "kind" | "mediaInputs">;
type ProjectRun = Pick<ProjectContent, "name" | "constraints">;
type ProjectWriting = Pick<ProjectContent, "name" | "brief">;
type ProjectToolOptions = {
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
    annotations: ToolAnnotations,
  ): unknown;
  server: McpServer;
  media: McpMedia;
  owner: string;
  refs: string;
  chat?: string;
  namedInTier: (profiles: ModelProfile[], value: string) => { profile: ModelProfile };
};
type ProjectsResponse = { project?: Project | null; projects: Project[] };
type Theme = { id: string; label: string };

const tierWords: Readonly<Record<string, Tier | undefined>> = {
  "super fast": "turbo",
  ...Object.fromEntries(mcpTiers.map((t) => [t, t])),
};
const maxChats = 500;
const keptReferencesMs = 30 * 60_000;

function requestedName(title?: string, request?: string, subject = "set|series") {
  if (!title || !request) return false;
  const name = RegExp.escape(title);
  const quoted = String.raw`(?:["“]${name}["”]|['‘]${name}['\u2019])`;
  const target = String.raw`(?:it|this(?:\s+(?:${subject}))?|(?:the|that|our|my)\s+(?:${subject}))`;
  const direct = String.raw`(?:call|name|title|label)\s+${target}\s+(?:as\s+)?(?:${quoted}|${name}(?=\s*(?:[.!?,;:]|$)))`;
  const assignment = String.raw`(?:use|keep|choose)\s+(?:${quoted}|${name})\s+as\s+(?:the|this)\s+(?:${subject})\s+(?:name|title)\b`;
  const affirmative = String.raw`(?<!\b(?:don't|don\u2019t|do not|never|not|avoid)\s+(?:ever\s+)?)`;
  return new RegExp(String.raw`\b${affirmative}(?:${direct}|${assignment})`, "iu").test(request);
}

/** A placeholder only names the set when the person asked for that name. */
export function descriptiveSetTitle(title?: string, request?: string) {
  return title && (!placeholderTitle(title) || requestedName(title, request)) ? title : undefined;
}

export function descriptiveResultTitle(title?: string, request?: string) {
  const subject = String.raw`(?:\w+\s+)?(?:clip|image|photo|result|variant|video)`;
  return placeholderTitle(title) && !requestedName(title, request, subject) ? "" : title;
}

/**
 * Each conversation's own choices, which a summarised chat forgets: LoRAs off, the model or tier
 * per kind, count and set name. Read and written through the runtime store on each call, so every
 * replica sees them.
 */
export function createChatChoices({
  dataDir,
  now = Date.now,
}: {
  dataDir: string;
  now?: () => number;
}) {
  const key = (owner: string | null | undefined, chat: string) => `${owner || ""}\n${chat}`;
  const all = () =>
    (readRuntimeDocument(dataDir, "mcp-chat-choices") as
      | Record<string, StoredChoices>
      | undefined) ?? {};
  return {
    read: (owner: string, chat?: string): ChatChoices =>
      chat ? all()[key(owner, chat)] || {} : {},
    /** Remembers what a generate call chose; `profileId` is the one model it resolved to, if named. */
    remember(owner: string, chat: string | undefined, input: GenerateChoices, profileId?: string) {
      if (!chat) return;
      const saved = all();
      const choices = { ...saved[key(owner, chat)] };
      if (Array.isArray(input.loras)) {
        if (input.loras.length) delete choices.loras;
        else choices.loras = false;
      }
      const kind = input.kind || "image";
      if (profileId) choices[kind] = { profile_id: profileId };
      else if (input.tier) choices[kind] = { tier: input.tier };
      if (input.count) choices.count = input.count;
      if (requestedName(input.title, input.request)) choices.setName = input.title;
      delete saved[key(owner, chat)];
      saved[key(owner, chat)] = { ...choices, at: now() };
      const keys = Object.keys(saved);
      for (const old of keys.slice(0, Math.max(0, keys.length - maxChats))) delete saved[old];
      writeRuntimeDocument(dataDir, "mcp-chat-choices", saved);
    },
    /**
     * Remembers the references a generate call named (attached images arrive on their own turn
     * only), or forgets them for an empty list.
     */
    rememberReferences(owner: string, chat: string | undefined, ids: string[]) {
      if (!chat) return;
      const saved = all();
      const choices = { ...saved[key(owner, chat)] };
      if (ids.length) choices.references = { ids, at: now() };
      else delete choices.references;
      saved[key(owner, chat)] = { ...choices, at: now() };
      writeRuntimeDocument(dataDir, "mcp-chat-choices", saved);
    },
    /** The account's chats with something remembered, newest first, for Settings › Taste › Chat Choices. */
    list(account: AccountIdentity, at = now()) {
      return Object.entries(all())
        .flatMap(([stored, { references, image, video, loras, count, setName, at: used }]) => {
          const [owner, chat] = stored.split("\n");
          if (!recordBelongsToAccount({ ownerId: owner }, account)) return [];
          const kept = references && at - references.at < keptReferencesMs;
          const shown = {
            ...(image ? { image } : {}),
            ...(video ? { video } : {}),
            ...(loras === false ? { loras } : {}),
            ...(Number(count) > 1 ? { count } : {}),
            ...(setName ? { title: setName } : {}),
            ...(kept
              ? {
                  references: {
                    count: references.ids.length,
                    until: new Date(references.at + keptReferencesMs).toISOString(),
                  },
                }
              : {}),
          };
          return Object.keys(shown).length
            ? [{ chat, ...shown, at: new Date(used).toISOString() }]
            : [];
        })
        .sort((a, b) => b.at.localeCompare(a.at));
    },
    /** Forgets what the account's chat remembered. */
    forget(account: AccountIdentity, chat?: string) {
      const saved = all();
      for (const stored of Object.keys(saved)) {
        const [owner, named] = stored.split("\n");
        if (
          (chat === undefined || named === chat) &&
          recordBelongsToAccount({ ownerId: owner }, account)
        )
          delete saved[stored];
      }
      writeRuntimeDocument(dataDir, "mcp-chat-choices", saved);
    },
  };
}

/** Settings › Taste › Chat Choices' list of what each chat remembers, and Clear. */
export function registerChatChoiceRoutes(
  app: Parameters<typeof directRoute>[0],
  { dataDir }: { dataDir: string },
) {
  const choices = createChatChoices({ dataDir });
  directRoute(app, "GET", "/api/chat-choices", (account) => ({
    status: 200,
    payload: { chats: choices.list(account) },
  }));
  directRoute(app, "DELETE", "/api/chat-choices", (account) => {
    choices.forget(account);
    return { status: 200, payload: { chats: choices.list(account) } };
  });
  directRoute(app, "DELETE", "/api/chat-choices/:chat", (account, { params }) => {
    choices.forget(account, params.chat);
    return { status: 200, payload: { chats: choices.list(account) } };
  });
}

/**
 * A generate call with the chat's earlier choices filled in where it left them out (the model is
 * generate's, as a model named in the request wins), and what it kept.
 */
export function keptChoices<T extends GenerateChoices>(
  choices: ChatChoices,
  input: T,
  at = Date.now(),
) {
  const next: T & GenerateChoices = { ...input };
  const kept = [];
  // A follow-up ("go" after a preview) keeps the chat's recent references unless it names its own.
  const references = choices.references;
  if (
    input.reference_asset_ids === undefined &&
    !input.character &&
    references?.ids.length &&
    at - references.at < keptReferencesMs
  ) {
    next.reference_asset_ids = references.ids;
    kept.push(
      `references ${references.ids.join(", ")} (pass reference_asset_ids: [] to leave them out)`,
    );
  }
  if (input.title === undefined && choices.setName) next.title = choices.setName;
  if (input.loras === undefined && choices.loras === false) {
    next.loras = [];
    kept.push("no LoRAs");
  }
  const several = input.profile_ids || input.each_profile;
  const tier = choices[input.kind || "image"]?.tier;
  if (!input.tier && input.profile_id === undefined && !several && tier) {
    next.tier = tier;
    kept.push(tier);
  }
  const prompts = Array.isArray(input.prompts) ? input.prompts.length : 0;
  const count = choices.count;
  if (
    !input.count &&
    count !== undefined &&
    count > 1 &&
    prompts &&
    prompts * count <= maxJobsPerCall
  ) {
    next.count = count;
    kept.push(`${count} each`);
  }
  return { args: next, kept };
}

/** The brief as one line for generate's reply, so the chat keeps writing to it; "" without one. */
export function briefLine({ name, brief }: ProjectWriting) {
  const summary = [briefSummary(brief), brief.loras?.length && `LoRAs ${brief.loras.join(", ")}`]
    .filter(Boolean)
    .join("; ");
  return summary ? `Project ${name}: ${summary}. Keep prompts to it. ` : "";
}

/**
 * A generate call's arguments under the project's constraints, and what changed: LoRAs off runs
 * none, an aspect or resolution it doesn't allow gives way to its first, and numbers keep to
 * their ranges. Defaults the call leaves out are kept to them as it queues (`projectFit`).
 */
export function projectArgs<T extends ProjectInput>({ name, constraints }: ProjectRun, args: T) {
  const next: ProjectInput = { ...args };
  const notes = [];
  if (constraints.loras === "none") {
    if (args.loras?.length) notes.push(`LoRAs are off in ${name}, so none ran.`);
    next.loras = [];
  }
  for (const [key, allowed] of [
    ["aspect", constraints.aspects],
    ["resolution", constraints.resolutions],
  ] as const) {
    if (!allowed.length || allowed.some((value) => value === args[key])) continue;
    if (args[key]) notes.push(`${name} allows ${allowed.join(", ")}, so it ran ${allowed[0]}.`);
    next[key] = allowed[0];
  }
  const numbers = Object.fromEntries(
    projectRangeInputs.filter((key) => args[key] !== undefined).map((key) => [key, args[key]]),
  );
  const changes = fitProjectInput(constraints, undefined, numbers);
  Object.assign(next, numbers);
  if (changes.length) notes.push(`${name} keeps ${changes.join(", ")}.`);
  return {
    args: next as Omit<T, "aspect" | "resolution"> & Pick<ProjectInput, "aspect" | "resolution">,
    note: notes.map((note) => `${note} `).join(""),
  };
}

/**
 * What queueing checks of each submission under the project: it keeps the profile's defaults
 * and the resolved LoRAs to the constraints and says what changed.
 */
export const projectFit =
  ({ name, constraints }: ProjectRun) =>
  (profile: Pick<ModelProfile, "capabilities">, input: Record<string, unknown>) => {
    const changes = fitProjectInput(constraints, profile.capabilities, input);
    return changes.length ? `${name} keeps ${changes.join(", ")}.` : "";
  };

/**
 * Refuses prompts that name something the brief avoids, before any queues: an image model draws
 * what a prompt names, even after "no".
 */
export function assertAvoided({ name, brief }: ProjectWriting, prompts: readonly string[]) {
  const terms = brief.avoid
    .split(/[,;\n]+/)
    .map((term) => term.trim().replace(/^(?:no|without)\s+/i, ""))
    .filter(Boolean)
    .map((term) => ({
      term,
      exact: new RegExp(`(?<![\\p{L}\\p{N}])${RegExp.escape(term)}(?![\\p{L}\\p{N}])`, "iu"),
    }));
  for (const [index, prompt] of prompts.entries())
    for (const { term, exact } of terms)
      if (exact.test(prompt))
        throw new Error(
          `Prompt ${index + 1} names "${term}", which ${name} avoids; models draw what a prompt names, even after "no". Leave it out and call generate again; never remove an avoid to get past this.`,
        );
}

/**
 * The chosen models under the project's: where it lists profiles of the targets' kind, only those
 * run, the first ready one that takes the references (in the wanted tier first) standing in.
 * `known` is every profile the account has, ready or not, to read each listed one's kind.
 */
export function projectTargets<P extends ProjectProfile, T extends { profile: P; note?: string }>(
  { name, constraints }: ProjectRun,
  targets: T[],
  known: P[],
  { references = 0, eligible }: { references?: number; eligible?: (profile: P) => boolean } = {},
) {
  const kind = targets[0]?.profile.kind;
  const listed = constraints.profiles
    .map((id) => known.find((profile) => profile.id === id))
    .filter((profile): profile is P => profile !== undefined && profile.kind === kind);
  if (!listed.length) return { targets, note: "" };
  const allowed = new Set(listed.map((profile) => profile.id));
  const kept = targets.filter(({ profile }) => allowed.has(profile.id));
  if (kept.length === targets.length) return { targets, note: "" };
  const label = (profile: P) => profile.label || profile.id;
  const others = targets
    .filter(({ profile }) => !allowed.has(profile.id))
    .map(({ profile }) => label(profile));
  if (kept.length)
    return {
      targets: kept,
      note: `${name} runs only on ${listed.map(label).join(", ")}, so ${others.join(", ")} didn't. `,
    };
  const fits = (profile: P) =>
    (profile.mediaInputs || []).length >= references && eligible?.(profile) !== false;
  const pick = listed.find(fits) || listed[0];
  return {
    targets: [{ profile: pick, note: "" }],
    note: `${name} runs only on ${listed.map(label).join(", ")}, so ${label(pick)} ran instead of ${others.join(", ")}. `,
  };
}

function matchesAspect(
  aspect: string,
  { width, height }: Pick<ReuseInput, "width" | "height">,
  profile: Pick<ModelProfile, "constraints">,
) {
  if (!(width > 0 && height > 0)) return false;
  if (aspect === "portrait") return height > width;
  if (aspect === "landscape") return width > height;
  if (aspect === "square") return width === height;
  const [across, down] = aspect.split(":").map(Number);
  const widthStep = profile.constraints?.width?.step || 16;
  const heightStep = profile.constraints?.height?.step || 16;
  // A named ratio can land between points on the model's dimension grid.
  return Math.abs(width * down - height * across) <= (widthStep * down + heightStep * across) / 2;
}

/** An exact follow-up keeps its selected settings or is refused before admission. */
export function assertProjectReuse(
  project: ProjectRun,
  profile: ModelProfile,
  input: ReuseInput,
  known: ModelProfile[],
) {
  const { name, constraints } = project;
  const refuse = (setting: string) => {
    throw new Error(
      `${setting} conflicts with ${name}'s current constraints. Call generate to follow them, or change the project before reusing this result.`,
    );
  };
  const { targets } = projectTargets(project, [{ profile }], known);
  if (targets[0].profile.id !== profile.id) refuse(profile.label || profile.id);
  const { loras } = constraints;
  if (
    input.loras.length &&
    (loras === "none" || (loras.length && input.loras.some((lora) => !loras.includes(lora.name))))
  )
    refuse("This LoRA stack");
  if (
    constraints.aspects.length &&
    !constraints.aspects.some((aspect) => matchesAspect(aspect, input, profile))
  )
    refuse(`This run's ${input.width}×${input.height} aspect`);
  const { width, height } = input;
  const dimension = width >= height ? "width" : "height";
  const { step } = profile.constraints?.[dimension] ?? {};
  const sized = (resolution: Parameters<typeof resolutionSize>[1]) =>
    profile.options?.resolutions?.length && input.resolution
      ? String(input.resolution).toUpperCase() === resolution
      : Math.max(width, height) ===
        snapDimension(resolutionSize({ width: 1, height: 1 }, resolution).width, { step });
  if (constraints.resolutions.length && !constraints.resolutions.some(sized))
    refuse(`This run's ${input.resolution || `${width}×${height}`} size`);
  const changes = fitProjectInput(constraints, profile.capabilities, { ...input, loras: [] });
  if (changes.length)
    refuse(`This run's ${changes.map((change) => change.split(" ")[0]).join(", ")}`);
}

/** The only Taste constraint on generation submitted through MCP. */
export async function accountExclusions(
  media: McpMedia,
  owner: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const taste = await media
    .request("GET", "/api/taste", undefined, owner, { signal })
    .catch(() => null);
  return taste?.preferences?.exclusions || [];
}

const exclusionLead = new Set([
  "a",
  "an",
  "any",
  "avoid",
  "never",
  "no",
  "not",
  "some",
  "the",
  "without",
]);
const danglingLink = new Set(["and", "holding", "of", "or", "with"]);
const wordsIn = (text: string) => [...text.matchAll(/[\p{L}\p{N}]+/gu)];
const contentWords = (text: string) =>
  wordsIn(text).filter(([word]) => !exclusionLead.has(word.toLowerCase())).length;

/** The shortest run of up to five words in `text` that names `motif`: [start, end, its words]. */
function motifSpan(text: string, motif: string): [number, number, string] | null {
  const words = wordsIn(text);
  for (let size = 1; size <= 5; size++)
    for (let first = 0; first + size <= words.length; first++) {
      const start = words[first].index;
      const last = words[first + size - 1];
      const end = last.index + last[0].length;
      if (mentionsMotif(text.slice(start, end), motif)) {
        // A leading "no" or article goes with it, as does a link left dangling before a break.
        const word = (index: number) => words[index][0].toLowerCase();
        const spaced = (index: number) =>
          /^\s+$/.test(
            text.slice(words[index - 1].index + words[index - 1][0].length, words[index].index),
          );
        let at = first;
        while (at > 0 && exclusionLead.has(word(at - 1)) && spaced(at)) at--;
        if (
          at > 0 &&
          danglingLink.has(word(at - 1)) &&
          spaced(at) &&
          /^\s*(?:[,.;:!?)]|$)/.test(text.slice(end))
        )
          at--;
        return [words[at].index, end, text.slice(start, end)];
      }
    }
  return null;
}

const tidied = (text: string) =>
  text
    .replace(/\(\s*\)|\[\s*\]/g, "")
    .replace(/[ \t]+([,.;:!?)])/g, "$1")
    .replace(/([,;:])(?:\s*[,;:])+/g, "$1")
    .replace(/[,;:]+(?=[.!?])/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/(^|\n)[\s,;:.-]+/g, "$1")
    .replace(/[\s,;:-]+$/, "")
    .trim();

/**
 * Prompts without what the account's Taste exclusions name (an image model draws what a prompt
 * names, even after "no"): each named phrase goes, with its "no" or article, and the reply says
 * what went. A prompt that would keep fewer than two words is refused, since what would remain
 * is no longer the request. `excluded` maps each changed prompt to the words removed from it.
 */
export function withoutTasteExclusions(exclusions: string[], prompts: readonly string[]) {
  const motifs = explicitExclusions(exclusions);
  const excluded: Record<string, string[]> = {};
  const removed: { index: number; named: string }[] = [];
  const cleaned = prompts.map((prompt, index) => {
    if (!prompt) return prompt;
    let next = prompt;
    const words = [];
    for (const motif of motifs)
      for (let span = motifSpan(next, motif); span; span = motifSpan(next, motif)) {
        const [start, end, named] = span;
        next = `${next.slice(0, start)}${next.slice(end)}`;
        words.push(named);
        removed.push({ index, named });
      }
    if (!words.length) return prompt;
    next = tidied(next);
    if (contentWords(next) < 2)
      throw new Error(
        `Prompt ${index + 1} is little more than ${words.map((word) => `"${word}"`).join(", ")}, which your Taste Profile excludes. Tell the user; they can edit exclusions in Settings › Taste.`,
      );
    excluded[next] = [...new Set([...(excluded[next] || []), ...words])];
    return next;
  });
  const note = removed.length
    ? `Removed for the user's Taste exclusions: ${removed
        .map(
          ({ index, named }) =>
            `"${named}"${prompts.length > 1 ? ` from prompt ${index + 1}` : ""}`,
        )
        .join(", ")}. Tell the user. `
    : "";
  return { prompts: cleaned, excluded, note };
}

/** Registers project: a chat attaches to one so generate keeps to its brief and constraints. */
export function registerProjectTool({
  tool,
  server,
  media,
  owner,
  refs,
  chat,
  namedInTier,
}: ProjectToolOptions) {
  const api = (method: string, route: string, body: unknown, signal: AbortSignal) =>
    media.request(method, route, body, owner, { signal });
  const projectsPath = "/api/dream/projects";
  const readProjects = (signal: AbortSignal): Promise<ProjectsResponse> =>
    api(
      "GET",
      chat ? `${projectsPath}?chat=${encodeURIComponent(chat)}` : projectsPath,
      undefined,
      signal,
    );
  const named = (projects: Project[], value: string) => {
    const exact = projects.find((entry) => entry.id === value);
    if (exact) return exact;
    const key = projectNameKey(value);
    const matches = projects.filter((entry) => projectNameKey(entry.name) === key);
    if (matches.length > 1)
      throw new Error(
        `More than one project is named "${value}". Use the intended project ID: ${matches.map(({ id }) => id).join(", ")}.`,
      );
    if (!matches.length)
      throw new Error(
        `No project "${value}". Projects: ${projects.map((entry) => entry.name).join(", ") || "none"}.`,
      );
    return matches[0];
  };
  const projectPath = (id: string) => `${projectsPath}/${encodeURIComponent(id)}`;
  const themes = async (signal: AbortSignal) => {
    const { themes = [] }: { themes?: Theme[] } = await api(
      "GET",
      templateCataloguePath,
      undefined,
      signal,
    );
    return themes.filter(({ id }) => id !== "custom").map(({ id, label }) => ({ id, label }));
  };
  const need = () => {
    if (!chat) throw new Error("This chat sends no conversation id, so it can't hold a project.");
    return chat;
  };
  /** Profile ids from names, ids or a tier ("turbo" lists every turbo profile). */
  const profileIds = async (values: string[]) => {
    const all: ModelProfile[] = await media.profiles("all", owner);
    return [
      ...new Set(
        values.flatMap((value) => {
          const tier = tierWords[value.trim().toLowerCase()];
          return tier
            ? profilesForTier(localUnlessAsked(all), tier).map((profile) => profile.id)
            : [namedInTier(all, value).profile.id];
        }),
      ),
    ];
  };
  const shown = async (project: Project | null | undefined) => {
    if (!project) return null;
    const { id, name, brief, constraints, paused, favoured, localTaste, cards, animationTheme } =
      project;
    const all: ModelProfile[] = constraints.profiles.length
      ? await media.profiles("all", owner).catch(() => [])
      : [];
    const label = (id: string) => all.find((profile) => profile.id === id)?.label || id;
    return {
      id,
      name,
      enabled: !paused,
      favoured: Boolean(favoured),
      local_taste: Boolean(localTaste),
      cards: cards ?? {},
      animation_theme: animationTheme ?? "",
      brief,
      constraints: {
        ...constraints,
        profiles: constraints.profiles.map(label),
      },
    };
  };
  tool(
    server,
    "project",
    "project",
    "Manage a Dream project. Specify its name or ID to delete.",
    {
      action: z
        .enum([
          "show",
          "results",
          "themes",
          "attach",
          "create",
          "update",
          "undo",
          "detach",
          "delete",
        ])
        .optional(),
      project: z.string().optional(),
      cursor: z.string().optional(),
      name: z.string().optional(),
      enabled: z.boolean().optional(),
      favoured: z.boolean().optional().describe("More Dream turns."),
      local_taste: z.boolean().optional().describe("Project-only ratings."),
      animation_theme: z.string().optional().describe('Theme ID, or "" for Automatic.'),
      cards: z
        .partialRecord(z.enum(["characters"]), z.string().min(1))
        .optional()
        .describe("Library IDs. {} clears."),
      description: z.string().optional(),
      styles: z.string().optional(),
      avoid: z.string().optional(),
      favourite_loras: z.array(z.string()).optional(),
      profiles: z.array(z.string()).optional().describe('ids, names or a tier ("turbo")'),
      // The other allowed inputs, as Studio's project constraints check them (shared/projects.ts).
      allowed: z
        .record(z.string(), z.unknown())
        .optional()
        .describe('aspects, resolutions, loras ([] any, "none"), sound, transparent, ranges'),
    },
    async (
      {
        action = "show",
        project,
        cursor,
        name,
        favourite_loras,
        profiles,
        allowed,
        enabled,
        favoured,
        local_taste,
        animation_theme,
        cards,
        ...text
      },
      signal,
    ) => {
      const brief = {
        ...text,
        ...(favourite_loras === undefined ? {} : { loras: favourite_loras }),
      };
      const attach = async (projectId: string | null) =>
        (await api("POST", "/api/dream/projects/attach", { chat: need(), projectId }, signal))
          .project;
      if (action === "detach") {
        await attach(null);
        return mcpJson({ project: null });
      }
      if (action === "attach") {
        if (!project) throw new Error("Pass project: its name or id.");
        const { projects } = await readProjects(signal);
        return mcpJson({ project: await shown(await attach(named(projects, project).id)) });
      }
      if (action === "themes") return mcpJson({ themes: await themes(signal) });
      if (action === "show") {
        const { project: current, projects } = await readProjects(signal);
        return mcpJson({
          project: await shown(project ? named(projects, project) : current),
          projects: projects.map(({ name }) => name),
        });
      }
      if (action === "results" || action === "undo" || action === "delete") {
        if (action === "delete" && !project)
          throw new Error("Pass the name or id of the project to delete.");
        const { project: current, projects } = await readProjects(signal);
        const selected = project ? named(projects, project) : current;
        if (!selected) throw new Error("Pass project: its name or id.");
        const route = projectPath(selected.id);
        if (action === "delete") {
          await api("DELETE", route, undefined, signal);
          return mcpJson({ deleted: selected.name });
        }
        if (action === "undo") {
          const { project: restored } = await api("POST", `${route}/undo`, {}, signal);
          return mcpJson({ project: await shown(restored) });
        }
        const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
        const { items = [], nextCursor }: { items?: MediaItem[]; nextCursor?: string } = await api(
          "GET",
          `${route}/results${query}`,
          undefined,
          signal,
        );
        media.noteNumbers(items);
        media.adopt(owner, refs, {
          jobs: [
            ...new Set(items.map(({ jobId }) => jobId).filter((id): id is string => Boolean(id))),
          ],
        });
        return mcpJson({
          project: selected.name,
          items: items.map((item) => {
            const index = outputIndex(item);
            return {
              type: item.type,
              title: item.resultMetadata?.title || item.title,
              ...(item.jobId && {
                ref: media.refOf(item.jobId, index),
                link: media.pageUrl(owner, item.jobId, index),
              }),
            };
          }),
          ...(nextCursor && { next_cursor: nextCursor }),
        });
      }
      const constraints = {
        ...allowed,
        ...(profiles ? { profiles: await profileIds(profiles) } : {}),
      };
      if (animation_theme && !(await themes(signal)).some(({ id }) => id === animation_theme))
        throw new Error(
          "Choose an available animation theme from themes, or pass an empty string.",
        );
      const body = {
        ...(name ? { name } : {}),
        ...(enabled !== undefined && { paused: !enabled }),
        ...(favoured !== undefined && { favoured }),
        ...(local_taste !== undefined && { localTaste: local_taste }),
        ...(animation_theme !== undefined && { animationTheme: animation_theme }),
        ...(cards !== undefined && { cards }),
        ...(Object.keys(brief).length ? { brief } : {}),
        ...(Object.keys(constraints).length ? { constraints } : {}),
      };
      if (action === "create") {
        if (!name) throw new Error("Pass name for the new project.");
        const created = (await api("POST", projectsPath, body, signal)).project;
        return mcpJson({ project: await shown(chat ? await attach(created.id) : created) });
      }
      if (!Object.keys(body).length) throw new Error("Pass what the user changed.");
      const current = project
        ? named((await readProjects(signal)).projects, project)
        : (await api("POST", `${projectsPath}/activity`, { chat: need() }, signal)).project;
      if (!current) throw new Error("This chat has no project: attach or create one first.");
      const updated = (await api("PUT", `${projectPath(current.id)}?by=chat`, body, signal))
        .project;
      return mcpJson({
        project: await shown(updated),
        note: "Tell the user what changed; they can undo it on Studio's Dream page.",
      });
    },
    { destructiveHint: true },
  );
}
