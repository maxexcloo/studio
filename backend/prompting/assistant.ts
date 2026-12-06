import { maxCardDescription, maxCardName, maxContextNotes } from "../../shared/characters.ts";
import {
  loraCompatibility,
  loraName,
  loraRejection,
  loraStrengthRange,
} from "../../shared/profiles.ts";
import { maxPromptCharacters } from "../../shared/queue.ts";
import { type PromptStyle, isAestheticPreset } from "../../shared/suggestions.ts";
import { promptWords, replyTitle, titleRule } from "../../shared/titles.ts";
import { captionCharacters, captionInstructions, captionTags } from "../domain/captions.ts";
/**
 * The prompt assistant engine: one OpenAI-compatible adapter behind every assistant
 * operation, shared by the Studio UI routes (assistant-routes.ts), the queue's writing stage
 * (prompt-stage.ts) and the MCP assistant and admin tools, so they cannot drift apart.
 *
 * It uses the gateway credentials (STUDIO_ASSISTANT_URL, _KEY) and asks Bifrost for a model
 * (`model()`) where the account runs text (its Text preference and that side's default model):
 * Local is available while a workload serves text. Studio's default profile applies on its side,
 * behind account choices, with the running local model and STUDIO_ASSISTANT_CLOUD_MODEL as
 * fallbacks. A local text call makes a shared GPU worker swap out its current image model.
 * When the cloud model is out, text runs on the running local model for a while (`chat`).
 * For an account with uncensored access, the default cloud model can have an uncensored counterpart.
 * Structured calls turn reasoning off with `reasoning_effort` (`reasoningEfforts`).
 * Settings are read on every call, so a model picked in Settings applies at once.
 *
 * Every call has a timeout, strips `<think>` reasoning, and never logs prompt text. Each operation
 * has a deterministic fallback for when the model fails: the original prompt, the guide's negative,
 * or the LoRA pre-filter.
 */
import { defaultTextProfileKey, defaultTextSide } from "../domain/generation-defaults.ts";
import { type ModelImage, userContent } from "../domain/model-content.ts";
import { reviewInstructions, reviewReply } from "../domain/review.ts";
import type { PromptWriter } from "../domain/taste.ts";
import {
  americanEnglish,
  australianEnglish,
  avoidFiller,
  contentRule,
  fidelity,
  keepDescriptions,
  matchEffort,
  plainWords,
  precedence,
  proportionate,
  standalonePrompt,
  storyContext,
  subjectFirst,
  suggestionChoices,
  writerGuide,
} from "../domain/writing-standard.ts";
import type { StudioDocument } from "../generation/custom-workflows.ts";
import { cleanTriggers } from "../lora/catalogue.ts";
import { strengthRange } from "../lora/policy.ts";
import { negativeUnused, recommendedNegative } from "../lora/prompts.ts";
import {
  AssistantError,
  createThinkFilter,
  gatewaySettings,
  readServerSentEvents,
  replyThinking,
  stripThinking,
} from "../providers/assistant.ts";
import { logger } from "../runtime/crash-log.ts";
import type { createLocalText } from "../runtime/services.ts";
import { familyUpsampler, maxInstructionCharacters } from "./assistant-presets.ts";
import { promptInstruction } from "./prompt-instructions.ts";
import { promptStyleStore } from "./prompt-styles.ts";

type Profile = NonNullable<Parameters<typeof loraCompatibility>[1]> & {
  label?: string;
  displayName?: string;
  kind?: string;
  capabilities?: { negativePrompt?: boolean };
};
type Guide = {
  presets?: Record<string, unknown>;
  negative?: { default?: unknown };
};
export type LoraInfo = NonNullable<Parameters<typeof loraCompatibility>[0]> &
  NonNullable<Parameters<typeof loraStrengthRange>[0]> & {
    description?: string;
    guidance?: string;
    negative?: unknown;
    note?: string;
    role?: string;
    type?: string;
    hidden?: boolean;
    tags?: string[];
    triggers?: string[];
  };
export type Lora = { name: string; info?: LoraInfo };
type Filters = {
  profile: Profile;
  prompt?: string;
  loras?: Lora[];
  liked?: string[];
  limit?: number;
};
type WriterOptions = { signal?: AbortSignal; writer?: PromptWriter };
type ImageOptions = WriterOptions & { image: ModelImage };
type StreamCallback = (text: string) => void;
type ChatOptions = {
  model?: string;
  call?: string;
  messages?: { role: string; content: ReturnType<typeof userContent> }[];
  reasoningEffort?: string | null;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  onDelta?: StreamCallback;
  onThinking?: StreamCallback;
  timeout?: number;
};
type Usage = {
  prompt_tokens?: number;
  completion_tokens?: number;
  completion_tokens_details?: { reasoning_tokens?: number };
  prompt_tokens_details?: { cached_tokens?: number; cached_write_tokens?: number };
  prompt_cache_hit_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
};
type ModelDetails = { id: string; label: string; provider?: string };
type GatewayModel = { id?: unknown; name?: unknown; provider?: unknown; owned_by?: unknown };
type ReplyObject = Record<string, unknown>;
type DraftTemplate = StudioDocument & { studio: NonNullable<StudioDocument["studio"]> };
type DraftOptions = {
  id?: string;
  template: DraftTemplate;
  modelFile?: string;
  recommended?: ReplyObject;
  uncensored?: boolean;
};

// A gallery item's title, from its prompt.
const titleInstructions = () =>
  promptInstruction("gallery-title", {
    australianEnglish,
    plainWords,
    titleRule,
  });
// A character's description, which leads a prompt with its images. Clothing stays out: a
// character changes outfits, and a described one fights the prompt's.
const characterInstructions = () =>
  promptInstruction("describe-character", {
    maxCardDescription,
  });
// Name ideas for a character from its images (Save Person).
const nameIdeaInstructions = (count: number) =>
  promptInstruction("card-name-ideas", {
    count,
    cardKind: "character",
    media:
      "a proper first name that suits them, never a real person's name or identity or a description of their looks",
    maxCardName,
  });
// The calls idle work makes on its own, and how many of them run at once.
const backgroundCalls = new Set(["caption", "enrich", "review", "title"]);
const backgroundSlots = 2;

// Default reasoning: `none` for structured or short replies, the model's default for prose.
const reasoningEfforts: Record<string, string | null> = {
  animate: null,
  caption: "none",
  character: "none",
  "card-ideas": "none",
  describe: "none",
  dream: "none",
  enrich: "none",
  guide: "none",
  loras: "none",
  negative: null,
  profile: "none",
  review: "none",
  rewrite: null,
  suggestions: "none",
  taste: "none",
  title: "none",
};
const maxCandidates = 20;
const maxCardIdeas = 10;
const maxRewriteExamples = 3;
const lookupTtlMs = 10 * 60_000;
const failedLookupTtlMs = 60_000;
// How long text stays on the running local model after the cloud model fails, before trying cloud again.
const cloudRetryMs = 2 * 60_000;
// Failures that mean the cloud model is out rather than the request being wrong.
const cloudOutage = (error: unknown) =>
  error instanceof AssistantError &&
  /^(?:timeout|unreachable|HTTP (?:429|5\d\d))$/.test(error.reason);

/** One written prompt from a reply: no reasoning, fences, labels or wrapping quotes, whitespace folded. */
export function cleanPrompt(text: unknown, limit = maxPromptCharacters) {
  let body = stripThinking(text)
    .replace(/^```[a-z]*\s*([\s\S]*?)\s*```$/i, "$1")
    .trim();
  body = body.replace(/^(?:rewritten\s+)?prompt\s*:\s*/i, "").trim();
  if (/^(["“])[\s\S]*(["”])$/.test(body) && !/["“”]/.test(body.slice(1, -1)))
    body = body.slice(1, -1).trim();
  // Blank lines stay: they separate sections, such as H3's.
  return body
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, limit);
}

/** The first JSON object or array in a reply, or null. */
function replyJson(text: string): unknown {
  const body = stripThinking(text)
    .replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1")
    .trim();
  const json = /[[{][\s\S]*[\]}]/.exec(body)?.[0];
  if (!json) return null;
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

const replyObject = (value: unknown): ReplyObject | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as ReplyObject) : null;

const words = (value: unknown) =>
  String(value || "")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) || [];
const stopWords = new Set([
  "a",
  "an",
  "and",
  "the",
  "of",
  "in",
  "on",
  "at",
  "with",
  "to",
  "for",
  "by",
  "from",
  "is",
  "are",
  "her",
  "his",
  "their",
  "its",
  "this",
  "that",
  "lora",
  "style",
  "v1",
  "v2",
]);
const meaningful = (value: unknown) =>
  words(value).filter((word) => word.length > 2 && !stopWords.has(word));
const one = (value: unknown, limit = 600) =>
  String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
/** Describe's system prompt: from the picture (`vision`) or its description, for a profile or none. */
const describeInstructions = ({
  vision,
  explicit = false,
  profile = {},
  guide = null,
  profiles = [],
  loras = [],
}: {
  vision: boolean;
  explicit?: boolean;
  profile?: Profile;
  guide?: unknown;
  profiles?: { id: string }[];
  loras?: Lora[];
}) =>
  promptInstruction("describe-upload", {
    source: vision
      ? promptInstruction("describe-visible-upload")
      : promptInstruction("describe-captioned-upload"),
    guide: profile?.id
      ? promptInstruction("describe-for-selected-model", {
          media: profile.kind === "video" ? "video" : "image",
          model: profile.label || profile.id,
          guide: writerGuide(guide) || "(none)",
        })
      : promptInstruction("describe-without-model-guide"),
    precedence: profile?.id ? precedence : "",
    fidelity: fidelity(),
    keepDescriptions: keepDescriptions(),
    standalonePrompt: standalonePrompt(),
    americanEnglish,
    contentRule: contentRule(explicit),
    avoidFiller: avoidFiller(),
    availableProfiles: JSON.stringify(profiles.map((item) => item.id).slice(0, 40)),
    availableLoRAs: JSON.stringify(loras.map((item) => item.name).slice(0, 40)),
  });
/** A caption reply (parsed JSON, else its raw text) as text cut to `captionCharacters` and tags; null without text. */
function captionReply(value: unknown, raw = "") {
  const parsed = replyObject(value);
  const text = one(typeof parsed?.text === "string" ? parsed.text : raw, captionCharacters);
  if (!text) return null;
  const tags = [
    ...new Set(
      (Array.isArray(parsed?.tags) ? parsed.tags : [])
        .filter((tag) => typeof tag === "string")
        .map((tag) => one(tag.toLowerCase(), 40))
        .filter(Boolean),
    ),
  ].slice(0, captionTags);
  return { text, tags };
}
const isRole = (info: LoraInfo) =>
  info.role === "acceleration" || info.role === "supporting" || info.hidden;
const isSlider = ({ name, info = {} }: Lora) =>
  info.type === "slider" || words(loraName(name, info)).some((word) => word === "slider");
/** A slider or concept LoRA changes one target, which must be visible in the shot to show. */
export const isTargeted = (lora: Lora) => isSlider(lora) || lora.info?.type === "concept";
const loraKeywords = (name: string, info: LoraInfo) =>
  new Set([
    ...meaningful(loraName(name, info)),
    ...cleanTriggers(info.triggers).flatMap(meaningful),
    ...(info.tags || []).flatMap(meaningful),
  ]);

/** A LoRA's suggested strength: the publisher's recommendation, a "Strength 0.7" note, else 1. */
function suggestedStrength(info: LoraInfo) {
  const noted = Number(
    /strength\s*:?\s*(-?\d+(?:\.\d+)?)/i.exec(`${info?.note || ""} ${info?.guidance || ""}`)?.[1],
  );
  return (
    info?.recommendedStrength ??
    info?.strengthRange?.default ??
    (Number.isFinite(noted) ? noted : 1)
  );
}

/**
 * The deterministic half of LoRA matching: LoRAs that may run on the profile (none it refuses, never
 * an acceleration or supporting file), scored by the request's words found in each one's title,
 * triggers and tags (description words count half), plus a small boost for LoRAs in liked results.
 * Returns at most `limit` candidates with a score above zero, best first.
 */
export function preFilterLoras({
  profile,
  prompt,
  loras = [],
  liked = [],
  limit = maxCandidates,
}: Filters) {
  const asked = new Set(meaningful(prompt));
  const boosted = new Set(liked);
  const scored = [];
  for (const { name, info = {} } of loras) {
    if (!name || isRole(info) || loraRejection(info, profile)) continue;
    const strong = loraKeywords(name, info);
    const weak = new Set(meaningful(info.description).filter((word) => !strong.has(word)));
    let score = 0;
    for (const word of asked) score += strong.has(word) ? 1 : weak.has(word) ? 0.5 : 0;
    if (!score) continue;
    if (boosted.has(name)) score += 0.5;
    if (loraCompatibility(info, profile) === "fits") score += 0.25;
    scored.push({ name, info, score });
  }
  return scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)).slice(0, limit);
}

/** Matches known video adapters without inferring a slider or concept's visibility from keywords. */
export function matchVideoLoras({
  profile,
  prompt,
  avoid,
  loras,
}: Filters & { avoid?: string; loras: Lora[] }) {
  const supported = loras.filter(
    (lora) => loraCompatibility(lora.info, profile) === "fits" && !isTargeted(lora),
  );
  const excluded = new Set(
    preFilterLoras({ profile, prompt: avoid, loras: supported }).map(({ name }) => name),
  );
  return preFilterLoras({ profile, prompt, loras: supported })
    .filter(({ name, score }) => score >= 1.25 && !excluded.has(name))
    .map(({ name }) => name);
}

const suggestion = (
  { name, info }: { name: string; info: LoraInfo },
  reason: unknown,
  strength = suggestedStrength(info),
) => {
  const { min, max } = loraStrengthRange(info);
  const bounded = Math.min(max, Math.max(min, strength));
  return {
    name,
    title: loraName(name, info),
    strength: Math.round(bounded * 100) / 100,
    triggers: cleanTriggers(info.triggers),
    reason: one(reason, 200),
  };
};

function rewriteInstructions({
  profile,
  guide,
  preset,
  instruction,
  context,
  explicit,
  references,
  vision,
  stack,
  examples,
  negative,
}: {
  profile: Profile;
  guide: Guide | null;
  preset: PromptStyle & { custom?: boolean };
  instruction: string;
  context: string;
  explicit: boolean;
  references: number;
  vision: boolean;
  stack: { triggers?: string[] }[];
  examples: string[];
  negative: boolean;
}) {
  const label = profile.label || profile.displayName || profile.id;
  const media = profile.kind === "video" ? "video" : "image";
  const customPreset = guide?.presets?.[preset.id];
  const override = typeof customPreset === "string" ? customPreset.trim() : "";
  const triggers = stack.flatMap((item) => cleanTriggers(item.triggers));
  return promptInstruction("rewrite", {
    media,
    label,
    precedence,
    fidelity: fidelity(),
    keepDescriptions: keepDescriptions(),
    standalonePrompt: standalonePrompt(),
    subjectFirst: subjectFirst(),
    proportionate: proportionate(),
    matchEffort: matchEffort(),
    americanEnglish,
    avoidFiller: avoidFiller(),
    referenceContext:
      references && vision
        ? promptInstruction("rewrite-with-visible-references", {
            references,
            referenceWording: references > 1 ? "s are" : " is",
            referenceWording2: references > 1 ? "them" : "it",
          })
        : "",
    unseenReferences:
      references && !vision
        ? promptInstruction("rewrite-without-visible-references", {
            references,
            referenceWording: references > 1 ? "s are" : " is",
            referenceWording2: references > 1 ? "them" : "it",
          })
        : "",
    triggerWords: triggers.length
      ? promptInstruction("keep-lora-trigger-words", {
          triggers: [...new Set(triggers)].join(", "),
        })
      : "",
    negativeAdvice: negative ? promptInstruction("rewrite-positive-prompt") : "",
    likedExamples: examples.length
      ? promptInstruction("use-liked-rewrite-examples", {
          likedPrompts: examples.map((example) => JSON.stringify(one(example, 160))).join(" "),
        })
      : "",
    guide: writerGuide(guide) || "(none; write a clear, specific natural-language prompt)",
    style: override || preset.instruction,
    customInstruction: preset.custom ? `Instruction: ${JSON.stringify(instruction)}` : "",
    story: storyContext(context ? { notes: context } : null),
    contentRule: contentRule(explicit),
  });
}

/** Whether a gateway text model is uncensored, including routes without it in their IDs. */
export const uncensoredText = (model: string) =>
  model === "local/auto" || model === "local/qwen3.8-27b-iq4r" || /uncensored/i.test(model);

/**
 * The engine, or null while the gateway is unset. Pass `environment` as a live object (process.env)
 * so model choices saved in Settings apply at once.
 */
export function createAssistant(
  environment = process.env,
  {
    fetchImpl = fetch,
    // Reasoning models think for tens of seconds before a reply, streamed or not.
    timeoutMs = 90_000,
    log = logger,
    now = Date.now,
    resolveSettings = () => gatewaySettings(environment),
    // The running local text model (runtime/services.ts); none without a runtime.
    localText = async () => null,
  }: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    log?: Partial<typeof logger>;
    now?: () => number;
    resolveSettings?: () => ReturnType<typeof gatewaySettings>;
    localText?: ReturnType<typeof createLocalText>;
  } = {},
) {
  if (!resolveSettings()) return null;
  const lookups = new Map<string, { value: ModelDetails[]; until: number }>();
  const settings = () => {
    const resolved = resolveSettings();
    if (!resolved)
      throw new AssistantError("The prompt assistant is not configured.", { status: 503 });
    return resolved;
  };

  // While cloud is out, text runs on the running local model (`chat` switches it over).
  let cloudDownUntil = 0;
  const isCloud = (model = "") => Boolean(model) && !model.startsWith("local/");
  /** The running local model that may stand in for `model` while cloud is out, if any. */
  async function standIn(model?: string, censoredOnly = false) {
    const local = isCloud(model) ? await localText() : null;
    return local && local.model !== model && !(censoredOnly && uncensoredText(local.model))
      ? local.model
      : null;
  }

  async function modelFor(task: string, explicit = false, writer?: PromptWriter) {
    const model = await chosenModel(task, explicit, writer);
    return (now() < cloudDownUntil && (await standIn(model, writer?.censoredOnly))) || model;
  }

  /** Studio's default text profile where its side runs and it is allowed, else that side's own. */
  async function chosenModel(_task: string, explicit = false, writer?: PromptWriter) {
    const side = defaultTextSide(environment);
    const local = side === "local" && (await localText());
    const configured = environment[defaultTextProfileKey];
    if (writer?.censoredOnly) {
      const candidates =
        side === "local" ? local && [configured, local.model] : [configured, settings().cloud];
      const allowed = candidates && candidates.find((model) => model && !uncensoredText(model));
      if (!allowed)
        throw new AssistantError("No text model is available for Dream's content setting.", {
          status: 503,
        });
      return allowed;
    }
    const fallback =
      configured &&
      side === (local ? "local" : "cloud") &&
      ((writer?.uncensored ?? explicit) || !uncensoredText(configured))
        ? configured
        : local
          ? local.model
          : settings().cloud;
    if (explicit || writer?.uncensored) {
      const { cloud, uncensoredCloud } = settings();
      if (fallback === cloud && uncensoredCloud) return uncensoredCloud;
    }
    return fallback;
  }

  /** Whether the model calls take reads images: a local one as its workload says, any other always. */
  async function supportsVision(writer?: PromptWriter) {
    const model = await modelFor("vision", false, writer);
    const local = await localText();
    return model.startsWith("local/") || model === local?.model ? Boolean(local?.vision) : true;
  }

  /** A cached GET against the gateway's root, or `fallback` (cached briefly) when it fails. */
  async function lookup(
    key: string,
    path: string,
    read: (answer: { data?: GatewayModel[] }) => ModelDetails[],
    fallback: ModelDetails[],
  ) {
    const cached = lookups.get(key);
    if (cached && cached.until > now()) return cached.value;
    const { root, key: token } = settings();
    let value = fallback;
    let ok = false;
    try {
      const response = await fetchImpl(`${root}${path}`, {
        headers: { Authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      if (response.ok) {
        value = read(await response.json());
        ok = true;
      } else await response.body?.cancel?.();
    } catch {
      /* Unreachable or not OpenAI-compatible: treated as unknown. */
    }
    lookups.set(key, { value, until: now() + (ok ? lookupTtlMs : failedLookupTtlMs) });
    return value;
  }

  /** The gateway's model names, for Settings; empty when it can't be asked. */
  async function listModelDetails() {
    return lookup(
      "models",
      "/v1/models",
      (answer) =>
        [
          ...new Set(
            (Array.isArray(answer?.data) ? answer.data : [])
              .map((item) => String(item?.id || ""))
              .filter(Boolean),
          ),
        ]
          .sort((a, b) => a.localeCompare(b))
          .map((id) => {
            const item = answer.data?.find((entry) => String(entry?.id || "") === id);
            const provider =
              typeof item?.provider === "string"
                ? item.provider
                : typeof item?.owned_by === "string"
                  ? item.owned_by
                  : "";
            return {
              id,
              label: typeof item?.name === "string" ? item.name : id,
              ...(provider ? { provider } : {}),
            };
          }),
      [],
    );
  }

  async function listModels() {
    return (await listModelDetails()).map((model) => model.id);
  }

  // Idle work's calls share backgroundSlots, leaving the text model room for people's requests.
  let backgroundActive = 0;
  const backgroundWaiting: (() => void)[] = [];
  async function request(options: ChatOptions = {}) {
    if (!backgroundCalls.has(options.call || "")) return send(options);
    if (backgroundActive < backgroundSlots) backgroundActive += 1;
    else await new Promise<void>((resolve) => backgroundWaiting.push(resolve));
    try {
      return await send(options);
    } finally {
      // A waiting call takes over the slot.
      const next = backgroundWaiting.shift();
      if (next) next();
      else backgroundActive -= 1;
    }
  }

  /**
   * One chat completion. With `onDelta` or `onThinking`, it streams: visible text (reasoning
   * stripped) goes to `onDelta` and reasoning (`reasoning_content` deltas and `<think>` blocks) to
   * `onThinking` as they arrive; a gateway that answers without streaming hands over each at once.
   * `call` names the call type, whose `reasoningEfforts` entry it sends unless the administrator's
   * model answers it. Resolves to { text, thinking, model, served, ms } with the final, reasoning-free text;
   * throws AssistantError.
   */
  async function send({
    model,
    call,
    reasoningEffort = call ? reasoningEfforts[call] : null,
    messages,
    temperature = 0.7,
    // Reasoning models spend part of this on thinking before the reply.
    maxTokens = 4000,
    signal,
    onDelta,
    onThinking,
    timeout: ms,
  }: ChatOptions = {}) {
    const { endpoint, key } = settings();
    const started = now();
    const stream = typeof onDelta === "function" || typeof onThinking === "function";
    let firstTextMs;
    const shown = (text: string) => {
      if (stream) firstTextMs ??= now() - started;
      if (typeof onDelta === "function") onDelta(text);
    };
    let reasoning = "";
    let source = "";
    // Reasoning from `reasoning_content` and from `<think>` blocks reads as separate paragraphs.
    const thought = (piece: string, from = "think") => {
      const text = `${reasoning && from !== source ? "\n\n" : ""}${piece}`;
      source = from;
      reasoning += text;
      onThinking?.(text);
    };
    const timer = AbortSignal.timeout(ms ?? timeoutMs);
    const body = {
      model,
      messages,
      temperature,
      max_tokens: maxTokens,
      stream,
      ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
      ...(call === "enrich" && { response_format: { type: "json_object" } }),
    };
    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
          Accept: stream ? "text/event-stream" : "application/json",
        },
        body: JSON.stringify(body),
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, timer]) : timer,
      });
    } catch (error) {
      if (signal?.aborted) throw new AssistantError("cancelled", { status: 499, cause: error });
      throw new AssistantError(timer.aborted ? "timeout" : "unreachable", {
        status: timer.aborted ? 504 : 502,
        cause: error,
      });
    }
    if (!response.ok) {
      await response.body?.cancel?.().catch(() => {});
      throw new AssistantError(`HTTP ${response.status}`, {
        status: response.status === 429 ? 429 : 502,
      });
    }
    let raw = "";
    let finish = "";
    let usage: Usage | undefined;
    // The model the gateway ran, which an alias such as `cloud/deepseek-flash` leaves to it.
    let served = "";
    try {
      if (
        stream &&
        /text\/event-stream/i.test(response.headers.get("content-type") || "") &&
        response.body
      ) {
        const filter = createThinkFilter(thought);
        for await (const event of readServerSentEvents(response.body)) {
          if (event?.error)
            throw new AssistantError(one(event.error.message || "stream error", 120));
          served ||= String(event?.model || "");
          if (event?.usage) usage = event.usage;
          const choice = event?.choices?.[0];
          if (choice?.finish_reason) finish = choice.finish_reason;
          const part = choice?.delta || choice?.message;
          if (typeof part?.reasoning_content === "string" && part.reasoning_content)
            thought(part.reasoning_content, "reasoning");
          const piece = typeof part?.content === "string" ? part.content : "";
          if (!piece) continue;
          raw += piece;
          const visible = filter.push(piece);
          if (visible) shown(visible);
        }
        const rest = filter.flush();
        if (rest) shown(rest);
      } else {
        const reply = await response.json();
        usage = reply?.usage;
        served = String(reply?.model || "");
        const choice = reply?.choices?.[0];
        const message = choice?.message;
        finish = String(choice?.finish_reason || "");
        raw = String(message?.content || "");
        const reasoned = String(message?.reasoning_content || "").trim();
        if (reasoned) thought(reasoned, "reasoning");
        if (replyThinking(raw)) thought(replyThinking(raw));
        if (stripThinking(raw)) shown(stripThinking(raw));
      }
    } catch (error) {
      if (error instanceof AssistantError) throw error;
      if (signal?.aborted) throw new AssistantError("cancelled", { status: 499, cause: error });
      throw new AssistantError(timer.aborted ? "timeout" : "unusable reply", {
        status: timer.aborted ? 504 : 502,
        cause: error,
      });
    }
    return {
      text: stripThinking(raw),
      finish,
      thinking: reasoning.trim(),
      raw,
      model,
      served,
      ms: now() - started,
      usage,
      firstTextMs,
    };
  }

  /**
   * `logged`, retried once on the running local model when the cloud model is out and nothing has
   * streamed yet; text then stays local for `cloudRetryMs`. A retry never swaps a censored model for
   * an uncensored one; `modelFor` applies the account's own rules once cloud is marked out.
   */
  async function chat(options: ChatOptions) {
    let streamed = false;
    const watch = (callback?: StreamCallback) =>
      callback &&
      ((text: string) => {
        streamed = true;
        callback(text);
      });
    try {
      return await logged({
        ...options,
        onDelta: watch(options.onDelta),
        onThinking: watch(options.onThinking),
      });
    } catch (error) {
      const local = cloudOutage(error) && (await standIn(options.model));
      if (!local) throw error;
      if (now() >= cloudDownUntil)
        log.warn?.(
          `Prompt assistant cloud model is out (${failure(error)}); using ${local} for ${cloudRetryMs / 60_000} minutes`,
        );
      cloudDownUntil = now() + cloudRetryMs;
      if (streamed || (uncensoredText(local) && !uncensoredText(options.model || ""))) throw error;
      return logged({ ...options, model: local });
    }
  }

  /** `request`, logged in one line: the call, the model asked and the one that answered, or why it failed. */
  async function logged(options: ChatOptions) {
    const started = now();
    const what = `Prompt assistant ${options.call} with ${options.model}`;
    let result;
    try {
      result = await request(options);
    } catch (error) {
      if (!(error instanceof AssistantError && error.reason === "cancelled"))
        log.warn?.(
          `${what} failed after ${now() - started} ms: ${error instanceof Error ? error.message : String(error)}`,
        );
      throw error;
    }
    const { finish, ...reply } = result;
    const by = reply.served && reply.served !== options.model ? ` (${reply.served})` : "";
    const usage = reply.usage;
    const details = usage?.prompt_tokens_details;
    const metrics = Object.entries({
      inputTokens: usage?.prompt_tokens,
      outputTokens: usage?.completion_tokens,
      reasoningTokens: usage?.completion_tokens_details?.reasoning_tokens,
      cacheReadTokens:
        details?.cached_tokens ?? usage?.prompt_cache_hit_tokens ?? usage?.cache_read_input_tokens,
      cacheWriteTokens: details?.cached_write_tokens ?? usage?.cache_creation_input_tokens,
      firstTextMs: reply.firstTextMs,
    })
      .filter(([, value]) => Number.isFinite(value))
      .map(([field, value]) => ` ${field}=${value}`)
      .join("");
    if (!reply.text) {
      const error = new AssistantError(
        finish === "length" ? "reply cut off at the token limit" : "empty reply",
      );
      log.warn?.(`${what}${by} failed after ${reply.ms} ms: ${error.message}${metrics}`);
      throw error;
    }
    log.info?.(`${what}${by} in ${reply.ms} ms${metrics}`);
    return reply;
  }
  const failure = (error: unknown) =>
    error instanceof AssistantError ? error.reason : "unusable reply";
  const rethrowCancel = (error: unknown) => {
    if (error instanceof AssistantError && error.reason === "cancelled") throw error;
  };

  /**
   * Rewrites a prompt with a preset, streaming through `onDelta`. Custom follows `instruction`;
   * `explicit` (the account holds Uncensored Models) lets it ask for explicit wording. References
   * are read only by a vision model; otherwise the rewrite is text-only and says so
   * (referencesRead: false).
   * FLUX.3's Enhance uses the maker's upsampler prompt verbatim, on the maker's upsampler model
   * while the gateway lists it. On failure the original prompt comes back with source "fallback"
   * and the reason.
   */
  async function rewrite({
    profile = {},
    guide = null,
    prompt,
    preset: presetId,
    instruction = "",
    context = "",
    explicit = false,
    references = [],
    stack = [],
    likedExamples,
    taste = [],
    negative = false,
    writer,
    signal,
    onStart,
    onDelta,
  }: {
    profile?: Profile;
    guide?: Guide | null;
    prompt?: string;
    preset?: string;
    instruction?: string;
    context?: string;
    explicit?: boolean;
    references?: ModelImage[];
    stack?: { name: string; strength?: number; enabled?: boolean; triggers?: string[] }[];
    likedExamples?: (limit: number) => Promise<string[]>;
    taste?: string[];
    negative?: boolean;
    onStart?: () => void;
    onDelta?: StreamCallback;
  } & WriterOptions = {}) {
    const styles = promptStyleStore();
    const presets = styles.usable("improve");
    const id = presetId ? String(presetId) : styles.defaultId(explicit, presets);
    const preset = presets.find((entry) => entry.id === id);
    const notes = String(context || "")
      .trim()
      .slice(0, maxContextNotes);
    if (!preset) throw new AssistantError("Choose a known preset.", { status: 400 });
    if (preset.uncensored && !explicit)
      throw new AssistantError(`${preset.label} needs Uncensored access for this account.`, {
        status: 403,
      });
    const asked = String(instruction || "")
      .trim()
      .slice(0, maxInstructionCharacters);
    if (preset.custom && !asked)
      throw new AssistantError("Describe how the prompt should change.", { status: 400 });
    const original = String(prompt || "")
      .trim()
      .slice(0, maxPromptCharacters);
    if (!original) throw new AssistantError("Enter a prompt to rewrite.", { status: 400 });
    const upsampler = preset.id === "enhance" ? familyUpsampler(profile) : null;
    const maker = upsampler && (await listModels()).includes(upsampler.model);
    const model = maker ? upsampler.model : await modelFor("rewrite", explicit, writer);
    const started = now();
    const images = Array.isArray(references) ? references.filter((image) => image?.data) : [];
    const vision = images.length ? maker || (await supportsVision(writer)) : false;
    let system;
    let user = original;
    if (upsampler) {
      const edit = images.length > 0 && vision;
      system = edit ? upsampler.edit : upsampler.text;
      if (edit)
        user = `Reference images follow in order (the first image, the second image, ...).\nUser request: ${original}\nOutput the caption.`;
    } else {
      // The person's writing taste (Settings › Taste) follows the prompt, as Animate's does.
      if (taste.length) user = [`Prompt: ${original}`, ...taste].join("\n");
      const examples = isAestheticPreset(preset.id)
        ? await likedExamples?.(maxRewriteExamples)
        : [];
      system = rewriteInstructions({
        profile,
        guide,
        preset,
        instruction: asked,
        context: notes,
        explicit,
        references: images.length,
        vision,
        stack,
        examples: examples?.slice(0, maxRewriteExamples) || [],
        negative,
      });
    }
    const base = {
      preset: preset.id,
      model,
      vision,
      referencesRead: vision && images.length > 0,
    };
    onStart?.();
    try {
      const reply = await chat({
        call: "rewrite",
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: userContent(user, images, vision) },
        ],
        temperature: maker ? 0 : upsampler ? 0.3 : 0.7,
        signal,
        onDelta,
      });
      const written = cleanPrompt(reply.text);
      if (!written) throw new AssistantError("unusable reply");
      return { ...base, prompt: written, source: "assistant", ms: now() - started };
    } catch (error) {
      rethrowCancel(error);
      // A refused rewrite says why rather than falling back to the prompt.
      if (error instanceof AssistantError && error.status === 400) throw error;
      return {
        ...base,
        prompt: original,
        source: "fallback",
        reason: failure(error),
        ms: now() - started,
      };
    }
  }

  /**
   * A negative prompt, or { negative: null, unused: true } when the profile takes none (its guide's
   * negative.effect is "none", or it has no negative input). The fallback is the guide's default.
   */
  async function negative({
    profile = {},
    guide = null,
    prompt,
    cfg,
    stack = [],
    infos = {},
    writer,
    signal,
  }: {
    profile?: Profile;
    guide?: Guide | null;
    prompt?: string;
    cfg?: number;
    stack?: { name: string; triggers?: string[] }[];
    infos?: Record<string, { negative?: unknown } | undefined>;
  } & WriterOptions = {}) {
    if (negativeUnused(guide) || profile?.capabilities?.negativePrompt === false)
      return { negative: null, unused: true, source: "guide" };
    const started = now();
    const fallback =
      recommendedNegative(guide, { cfg: cfg ?? 2, stack, infos }) ||
      String(guide?.negative?.default || "").trim();
    const model = await modelFor("negative", false, writer);
    const system = promptInstruction("negative", {
      media: profile.kind === "video" ? "video" : "image",
      model: profile.label || profile.id || "in use",
      americanEnglish,
      negativeAdvice: guide?.negative
        ? `The guide's negative advice: ${JSON.stringify(guide.negative)}`
        : "",
      guide: writerGuide(guide) || "(none)",
    });
    try {
      const reply = await chat({
        call: "negative",
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: `Positive prompt: ${one(prompt, maxPromptCharacters)}` },
        ],
        temperature: 0.3,
        signal,
      });
      const written = cleanPrompt(reply.text, 600).replace(/^negative(?: prompt)?\s*:\s*/i, "");
      if (!written) throw new AssistantError("unusable reply");
      return {
        negative: written,
        unused: false,
        source: "assistant",
        model,
        ms: now() - started,
      };
    } catch (error) {
      rethrowCancel(error);
      return {
        negative: fallback,
        unused: false,
        source: "fallback",
        reason: failure(error),
        model,
        ms: now() - started,
      };
    }
  }

  /**
   * LoRA suggestions for a prompt: the deterministic pre-filter, ranked by the model as JSON (at
   * most `limit`, only from the candidates). Without candidates there is no call; without a usable
   * reply only untargeted keyword matches come back.
   */
  async function matchLoras({
    profile = {},
    prompt,
    negative,
    loras = [],
    liked = [],
    limit = 4,
    signal,
    writer,
  }: {
    profile?: Profile;
    prompt?: string;
    negative?: string;
    loras?: Lora[];
    liked?: string[];
    limit?: number;
  } & WriterOptions = {}) {
    const candidates = preFilterLoras({ profile, prompt, loras, liked });
    if (!candidates.length)
      return {
        loras: [],
        source: "prefilter",
        reason: loras.length
          ? "No LoRA catalogue keywords match this prompt for the selected model."
          : "No LoRAs are available for the selected model.",
      };
    const started = now();
    const model = await modelFor("loras", false, writer);
    const listed = candidates.map(({ name, info }) => ({
      name,
      title: loraName(name, info),
      type: isSlider({ name, info }) ? "slider" : info.type,
      triggers: cleanTriggers(info.triggers),
      tags: (info.tags || []).slice(0, 10),
      about: one(info.description, 200),
      guidance: one(info.guidance, 200) || undefined,
      strength: strengthRange(info) || undefined,
    }));
    const positive = one(prompt, maxPromptCharacters);
    const excluded =
      profile.capabilities?.negativePrompt !== false && one(negative, maxPromptCharacters);
    const targetRule = candidates.some(isTargeted)
      ? `
Sliders and concepts change one target. Check each one's exact target against the full positive and negative prompts. Omit it if any sentence says the target is covered, hidden, out of frame, too small to see, or the effect itself should be avoided. An eyelid slider needs visible eyes. A skin-detail slider needs bare skin at the exact spot. A body-part slider or concept needs that part in frame: a close-up of the face rules out one for the chest, hips or legs. A size or shape target still shows through fitted clothing, but not under loose or bulky layers. A coat covering the shoulders rules out a skin-detail slider for those shoulders. A negative prompt excluding shoulder freckles rules out that effect even on bare shoulders. A mention of the same area is insufficient. Leave the shot unchanged.
For sliders and concepts, use this exact entry shape: {"name": "candidate name", "evidence": "bare shoulders", "strength": 0.8, "reason": "short reason"}. Evidence must be a verbatim phrase from the positive prompt establishing that the target itself is visible. If you cannot quote that evidence, omit it. Use a nonzero strength.`
      : "";
    const system = promptInstruction("suggest-loras", {
      model: profile.label || profile.id || "in use",
      limit,
      candidates: JSON.stringify(listed),
    });
    const byName = new Map(candidates.map((item) => [item.name, item]));
    try {
      const reply = await chat({
        call: "loras",
        model,
        messages: [
          { role: "system", content: system + targetRule },
          {
            role: "user",
            content: `Prompt: ${positive}${excluded ? `\nNegative prompt: ${excluded}` : ""}`,
          },
        ],
        temperature: 0.2,
        signal,
      });
      const parsed = replyJson(reply.text);
      const entries = Array.isArray(parsed) ? parsed : replyObject(parsed)?.loras;
      const picked: unknown[] | null = Array.isArray(entries) ? entries : null;
      if (!picked) throw new AssistantError("unusable reply");
      const result: ReturnType<typeof suggestion>[] = [];
      for (const entry of picked) {
        const item = replyObject(entry);
        if (!item) continue;
        const found = byName.get(String(item.name || ""));
        if (!found || result.some((entry) => entry.name === found.name)) continue;
        const slider = isSlider(found);
        const evidence = typeof item.evidence === "string" ? one(item.evidence, 240) : "";
        if (isTargeted(found)) {
          const keywords = loraKeywords(found.name, found.info);
          if (
            !evidence ||
            !positive.toLowerCase().includes(evidence.toLowerCase()) ||
            // A concept's own words describe its target; a slider's only name the area.
            (slider && !meaningful(evidence).some((word) => !keywords.has(word)))
          )
            continue;
        }
        const strength = Number(item.strength);
        const pick = suggestion(
          found,
          item.reason || "Fits the prompt",
          Number.isFinite(strength) ? strength : suggestedStrength(found.info),
        );
        if (slider && pick.strength === 0) continue;
        result.push(pick);
        if (result.length >= limit) break;
      }
      return { loras: result, source: "assistant", model, ms: now() - started };
    } catch (error) {
      rethrowCancel(error);
      return {
        loras: candidates
          .filter((item) => !isTargeted(item))
          .slice(0, limit)
          .map((item) => suggestion(item, "Matches words in your prompt")),
        source: "prefilter",
        reason: failure(error),
        ms: now() - started,
      };
    }
  }

  /**
   * A prompt from an image: with a vision model it is read, along with a negative, the best of the
   * offered profiles and LoRAs. Without vision, a `hint` (a caption or file name) is written up as
   * text only (vision: false); with no hint it is unavailable, with the reason. A `title` the
   * picture was posted under is context either way; `explicit` lets it word explicit content frankly.
   */
  async function describe({
    images = [],
    hint = "",
    title = "",
    explicit = false,
    profile = {},
    guide = null,
    profiles = [],
    loras = [],
    signal,
    writer,
  }: {
    images?: ModelImage[];
    hint?: string;
    title?: string;
    explicit?: boolean;
    profile?: Profile;
    guide?: unknown;
    profiles?: { id: string }[];
    loras?: Lora[];
  } & WriterOptions = {}) {
    const model = await modelFor("describe", explicit, writer);
    const started = now();
    const pictures = images.filter((image) => image?.data);
    const vision = pictures.length > 0;
    if (!vision && !String(hint).trim())
      return {
        available: false,
        vision: false,
        model,
        reason: "Add an image to describe.",
      };
    const system = describeInstructions({ vision, explicit, profile, guide, profiles, loras });
    try {
      const text = [
        vision ? "Describe this image." : `Description: ${one(hint, 2000)}`,
        title && `It was posted with the title: ${one(title, 300)}`,
      ]
        .filter(Boolean)
        .join("\n");
      const reply = await chat({
        call: "describe",
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: userContent(text, pictures, vision) },
        ],
        temperature: 0.4,
        signal,
      });
      const json = replyJson(reply.text);
      const parsed = replyObject(json);
      const written = cleanPrompt(
        typeof parsed?.prompt === "string" ? parsed.prompt : json ? "" : reply.text,
      );
      if (!written) throw new AssistantError("unusable reply");
      const known = new Set(loras.map((item) => item.name));
      const selected = profiles.find((item) => item.id === parsed?.profile);
      return {
        available: true,
        vision,
        model,
        prompt: written,
        negative: typeof parsed?.negative === "string" ? cleanPrompt(parsed.negative, 600) : "",
        profileId: selected?.id || "",
        loras: (Array.isArray(parsed?.loras) ? parsed.loras : [])
          .map(String)
          .filter((name) => known.has(name))
          .slice(0, 6),
        ms: now() - started,
      };
    } catch (error) {
      rethrowCancel(error);
      throw error instanceof AssistantError ? error : new AssistantError(failure(error));
    }
  }

  /**
   * A factual description of what an image shows and short search tags, for gallery search
   * (domain/captions.ts). The caller checks the model reads images. A reply that isn't the asked-for
   * JSON is kept as plain text without tags; the text is cut to `captionCharacters`.
   */
  async function caption({
    image,
    instructions = captionInstructions(),
    prompt,
    signal,
    writer,
  }: ImageOptions & { instructions?: string; prompt?: string }) {
    const model = await modelFor("caption", false, writer);
    const context = one(prompt, maxPromptCharacters);
    const instruction = context
      ? `Caption this image. Use the original generation prompt only to help name details you can see.
Prompt: ${context}`
      : "Caption this image.";
    const reply = await chat({
      call: "caption",
      model,
      messages: [
        { role: "system", content: instructions },
        { role: "user", content: userContent(instruction, [image], true) },
      ],
      temperature: 0.2,
      signal,
    });
    const read = captionReply(replyJson(reply.text), reply.text);
    if (!read) throw new AssistantError("unusable reply");
    return { ...read, model };
  }

  /**
   * How a result keeps its project's brief (domain/review.ts); the caller checks the model reads
   * images. Throws AssistantError on a reply without a score.
   */
  async function review({
    image,
    brief,
    explicit = false,
    signal,
    writer,
  }: ImageOptions & { brief: string; explicit?: boolean }) {
    const model = await modelFor("review", explicit, writer);
    const reply = await chat({
      call: "review",
      model,
      messages: [
        { role: "system", content: reviewInstructions() },
        { role: "user", content: userContent(`Brief:\n${brief}`, [image], true) },
      ],
      temperature: 0.2,
      signal,
    });
    const review = reviewReply(replyJson(reply.text) || {});
    if (!review) throw new AssistantError("unusable reply");
    return { ...review, model };
  }

  /**
   * One read of a finished image for every gallery task it still needs (domain/enrich.ts): its
   * caption, a title from its `prompt`, a review against `brief`, a suggested `prompt` for one
   * without its own (`describe`), and the viewer's next `steps` (the
   * caller's instructions and context, its reply left to the caller). Answers the tasks whose
   * replies were usable; throws AssistantError when none was. The caller checks the model reads
   * images.
   */
  async function enrich({
    image,
    prompt = "",
    caption = false,
    title = false,
    brief = "",
    describe = false,
    sourceTitle = "",
    explicit = false,
    steps,
    signal,
    writer,
  }: ImageOptions & {
    prompt?: string;
    caption?: boolean;
    title?: boolean;
    brief?: string;
    describe?: boolean;
    sourceTitle?: string;
    explicit?: boolean;
    steps?: { instructions: string; context: string; shape: string };
  }) {
    const tasks = [
      caption && ["caption", captionInstructions(), '{"text": "...", "tags": ["..."]}'],
      title &&
        prompt && [
          "title",
          `${titleInstructions()} Use the supplied image to resolve any differences from the prompt and name what is visible.`,
          '"..."',
        ],
      brief && ["review", reviewInstructions(), '{"score": 7, "miss": ""}'],
      describe && [
        "prompt",
        describeInstructions({ vision: true, explicit }),
        '{"prompt": "...", "negative": "", "profile": "", "loras": []}',
      ],
      steps && ["steps", steps.instructions, steps.shape],
    ].filter((entry): entry is string[] => Array.isArray(entry));
    const model = await modelFor("enrich", explicit && Boolean(brief || describe), writer);
    const context = one(prompt, maxPromptCharacters);
    const reply = await chat({
      call: "enrich",
      model,
      messages: [
        {
          role: "system",
          content: promptInstruction("enrich-gallery", {
            tasks: tasks.map(([key, text]) => `Task "${key}":\n${text}`).join("\n\n"),
            shape: `{${tasks.map(([key, , shape]) => `"${key}": ${shape}`).join(", ")}}`,
          }),
        },
        {
          role: "user",
          content: userContent(
            [
              context && `Prompt: ${context}`,
              brief && `Brief:\n${brief}`,
              describe && sourceTitle && `It was posted with the title: ${one(sourceTitle, 300)}`,
              steps && `For the steps:\n${steps.context}`,
              "Do each task for this image.",
            ]
              .filter(Boolean)
              .join("\n"),
            [image],
            true,
          ),
        },
      ],
      temperature: 0.2,
      signal,
    });
    const parsed = replyObject(replyJson(reply.text)) || {};
    const read: {
      model: string;
      caption?: NonNullable<ReturnType<typeof captionReply>>;
      title?: string;
      review?: NonNullable<ReturnType<typeof reviewReply>>;
      prompt?: string;
      steps?: unknown;
    } = { model };
    if (caption) {
      const value = captionReply(parsed.caption);
      if (value) read.caption = value;
    }
    if (title && prompt) {
      const value =
        typeof parsed.title === "string" && (replyTitle(parsed.title) || promptWords(prompt));
      if (value) read.title = value;
    }
    if (brief) {
      const value = replyObject(parsed.review);
      const review = value && reviewReply(value);
      if (review) read.review = review;
    }
    if (describe) {
      const prompt = replyObject(parsed.prompt)?.prompt;
      const written = cleanPrompt(typeof prompt === "string" ? prompt : "");
      if (written) read.prompt = written;
    }
    if (steps && parsed.steps) read.steps = parsed.steps;
    if (Object.keys(read).length === 1) throw new AssistantError("unusable reply");
    return read;
  }

  /** A character's description from its image; the caller checks the model reads images. */
  async function character({
    image,
    explicit = false,
    signal,
  }: {
    image: ModelImage;
    explicit?: boolean;
    signal?: AbortSignal;
  }) {
    const model = await modelFor("character", explicit);
    const reply = await chat({
      call: "character",
      model,
      messages: [
        {
          role: "system",
          content: promptInstruction("describe-card", {
            description: characterInstructions(),
            americanEnglish,
            contentRule: contentRule(explicit),
          }),
        },
        { role: "user", content: userContent("Describe this character.", [image], true) },
      ],
      temperature: 0.3,
      signal,
    });
    const description = one(reply.text, maxCardDescription).replace(/^["'“]+|["'”.\s]+$/g, "");
    if (!description) throw new AssistantError("unusable reply");
    return { description, model };
  }

  /**
   * Names for a character from its images, or one for a custom `request`, unlike those already
   * shown (`avoid`); the caller checks the model reads images.
   */
  async function nameIdeas({
    images,
    request = "",
    avoid = [],
    explicit = false,
    signal,
  }: {
    images: ModelImage[];
    request?: string;
    avoid?: string[];
    explicit?: boolean;
    signal?: AbortSignal;
  }) {
    const model = await modelFor("card-ideas", explicit);
    const count = request ? 1 : maxCardIdeas;
    const reply = await chat({
      call: "card-ideas",
      model,
      messages: [
        {
          role: "system",
          content: promptInstruction("card-ideas", {
            suggestion: nameIdeaInstructions(count),
            americanEnglish,
            contentRule: contentRule(explicit),
            suggestionChoices: suggestionChoices("card", explicit),
          }),
        },
        {
          role: "user",
          content: userContent(
            [
              "Suggest names for this character.",
              request && `What the person wants: ${one(request, 300)}`,
              avoid.length &&
                `Offer different ones from: ${avoid.map((idea) => one(idea, maxCardName)).join(" | ")}`,
            ]
              .filter(Boolean)
              .join("\n"),
            images,
            true,
          ),
        },
      ],
      temperature: 0.8,
      signal,
    });
    const ideas = replyObject(replyJson(reply.text))?.options;
    const options = [
      ...new Set(
        (Array.isArray(ideas) ? ideas : [])
          .map((idea: unknown) => one(idea, maxCardName).replace(/^["'“]+|["'”.\s]+$/g, ""))
          .filter(Boolean),
      ),
    ].slice(0, count);
    if (!options.length) throw new AssistantError("unusable reply");
    return { options, model };
  }

  /** A gallery item's title of a few words, summarised from its prompt; throws on an unusable reply. */
  async function title({ prompt, signal, writer }: WriterOptions & { prompt?: string } = {}) {
    const model = await modelFor("title", false, writer);
    const reply = await chat({
      call: "title",
      model,
      messages: [
        { role: "system", content: titleInstructions() },
        { role: "user", content: one(prompt, maxPromptCharacters) },
      ],
      temperature: 0.2,
      signal,
      // Titles answer in seconds; one stuck upstream gives way to the next item instead.
      timeout: 30_000,
    });
    const text = replyTitle(reply.text) || promptWords(prompt);
    if (!text) throw new AssistantError("unusable reply");
    return { title: text, model };
  }

  /**
   * A drafted prompting guide in the prompting.json pack schema, from a source page's text and the
   * nearest existing pack. Throws when the reply isn't a usable pack; callers mark it AI-drafted.
   */
  async function draftGuide({
    profile = {},
    family = "",
    sourceText = "",
    nearest = null,
    signal,
  }: {
    profile?: Profile;
    family?: string;
    sourceText?: string;
    nearest?: unknown;
    signal?: AbortSignal;
  } = {}) {
    const model = await modelFor("guide");
    const started = now();
    const system = promptInstruction("draft-guide", {
      media: profile.kind === "video" ? "video" : "image",
      model: profile.label || profile.id || family,
      family: family ? ` (family ${family})` : "",
      americanEnglish,
      nearestGuide: nearest ? `Nearest existing guide: ${writerGuide(nearest)}` : "",
      sourcePage: one(sourceText, 12000),
    });
    try {
      const reply = await chat({
        call: "guide",
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: "Draft the guide." },
        ],
        temperature: 0.3,
        signal,
      });
      const guide = validDraftGuide(replyJson(reply.text));
      if (!guide) throw new AssistantError("unusable reply");
      return { guide, aiDrafted: true, model, ms: now() - started };
    } catch (error) {
      rethrowCancel(error);
      throw error instanceof AssistantError ? error : new AssistantError(failure(error));
    }
  }

  /**
   * A drafted runtime profile (workflow JSON with a studio block) from a family template: the graph is the
   * template's, the model file replaces the template's, and only the name, description, uncensored marker
   * and recommended steps, CFG, sampler and scheduler come from the source page (read by the model,
   * else `recommended`). The caller checks it with validateProfileText before saving.
   */
  async function draftProfile({
    id,
    template,
    modelFile,
    recommended = {},
    sourceText = "",
    uncensored,
    signal,
  }: Omit<DraftOptions, "template"> & {
    template?: DraftTemplate;
    sourceText?: string;
    signal?: AbortSignal;
  } = {}) {
    if (!template || typeof template !== "object" || !template.studio || !template.graph)
      throw new AssistantError("Choose a family template with a studio block and a graph.", {
        status: 400,
      });
    let read = {};
    let source = "template";
    if (String(sourceText).trim()) {
      const system = promptInstruction("draft-profile");
      try {
        const reply = await chat({
          call: "profile",
          model: await modelFor("profile"),
          messages: [
            { role: "system", content: system },
            { role: "user", content: one(sourceText, 12000) },
          ],
          temperature: 0.1,
          signal,
        });
        read = replyObject(replyJson(reply.text)) || {};
        source = "assistant";
      } catch (error) {
        rethrowCancel(error);
      }
    }
    return {
      profile: draftedProfile({ id, template, modelFile, recommended, read, uncensored }),
      aiDrafted: true,
      source,
    };
  }

  return {
    settings,
    model: modelFor,
    supportsVision,
    listModels,
    listModelDetails,
    chat,
    rewrite,
    negative,
    matchLoras,
    describe,
    caption,
    enrich,
    review,
    character,
    nameIdeas,
    title,
    draftGuide,
    draftProfile,
  };
}

/** A drafted guide reduced to the pack schema, or null without a summary. */
export function validDraftGuide(input: unknown) {
  const value = replyObject(input);
  if (typeof value?.summary !== "string" || !value.summary.trim()) return null;
  const list = (items: unknown) =>
    (Array.isArray(items) ? items : [])
      .filter((item) => typeof item === "string" && item.trim())
      .map((item) => item.trim().slice(0, 1000))
      .slice(0, 20);
  const advice = replyObject(value.negative);
  const effect = advice?.effect;
  const negative =
    effect === "recommended" || effect === "optional" || effect === "none"
      ? {
          effect,
          ...(typeof advice?.default === "string" && effect !== "none"
            ? { default: advice.default.trim().slice(0, 500) }
            : {}),
        }
      : null;
  const sampling =
    value.sampling && typeof value.sampling === "object" && !Array.isArray(value.sampling)
      ? Object.fromEntries(
          Object.entries(value.sampling)
            .filter(([, item]) => ["string", "number", "boolean"].includes(typeof item))
            .slice(0, 20),
        )
      : null;
  return {
    ...(typeof value.name === "string" && value.name.trim()
      ? { name: value.name.trim().slice(0, 120) }
      : {}),
    summary: value.summary.trim().slice(0, 600),
    patterns: list(value.patterns),
    rules: list(value.rules),
    ...(sampling && Object.keys(sampling).length ? { sampling } : {}),
    pitfalls: list(value.pitfalls),
    ...(typeof value.example === "string" && value.example.trim()
      ? { example: value.example.trim().slice(0, 2000) }
      : {}),
    ...(negative ? { negative } : {}),
  };
}

/**
 * The template with the model file, recommended settings and page details in place. Pure.
 */
export function draftedProfile({
  id,
  template,
  modelFile,
  recommended = {},
  read = {},
  uncensored,
}: DraftOptions & { read?: ReplyObject }) {
  const profile = structuredClone(template);
  const meta = profile.studio;
  const previousModel = meta.defaults?.model;
  if (id) meta.id = id;
  if (typeof read.name === "string" && read.name.trim()) meta.name = read.name.trim().slice(0, 120);
  if (typeof read.description === "string" && read.description.trim())
    meta.description = read.description.trim().slice(0, 300);
  meta.defaults = { ...meta.defaults };
  if (modelFile) {
    meta.defaults.model = modelFile;
    // Loader inputs that named the template's file now name this one.
    for (const node of Object.values(profile.graph || {}))
      for (const [key, value] of Object.entries(node?.inputs || {}))
        if (previousModel && value === previousModel) node.inputs[key] = modelFile;
  }
  const number = (value: unknown, min: number, max: number) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : undefined;
  };
  const steps = number(read.steps ?? recommended.steps, 1, 200);
  const cfg = number(read.cfg ?? recommended.cfg, 0, 30);
  if (steps !== undefined) meta.defaults.steps = Math.round(steps);
  if (cfg !== undefined) meta.defaults.cfg = cfg;
  for (const key of ["sampler", "scheduler"]) {
    const value = read[key] ?? recommended[key];
    if (typeof value === "string" && /^[a-z0-9_+.-]{1,60}$/i.test(value))
      meta.defaults[key] = value;
  }
  // Unknown counts as uncensored until an administrator says otherwise.
  meta.uncensored =
    typeof uncensored === "boolean"
      ? uncensored
      : typeof read.uncensored === "boolean"
        ? read.uncensored
        : true;
  return profile;
}
