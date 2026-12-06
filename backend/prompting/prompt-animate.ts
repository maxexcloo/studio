import { animationModifierIds, maxModifiers } from "../../shared/animate.ts";
import { isCloudProfile } from "../../shared/profiles.ts";
import { type GenerationInput, maxPromptCharacters } from "../../shared/queue.ts";
import { type ModelImage, userContent } from "../domain/model-content.ts";
import type { PromptWriter as QueueWriter } from "../domain/queue.ts";
import type { PromptWriter } from "../domain/taste.ts";
import {
  americanEnglish,
  australianEnglish,
  contentRule,
  fidelity,
  filler,
  keepDescriptions,
  precedence,
  writerGuide,
} from "../domain/writing-standard.ts";
import { families } from "../model/family-catalogue.ts";
/**
 * The viewer's Animate menu: the prompt assistant writes an image-to-video motion prompt for the
 * frame a clip starts from and a theme, as the queue item's writing stage (prompt-stage.ts) or for
 * Review Prompt (assistant-routes.ts), through the same engine (assistant.ts). The writer
 * always knows the frame: it sees it when the running text model reads images, and otherwise reads
 * the frame's gallery caption; the prompt that made the frame is guidance on top. It also gets the
 * video profile's prompting guide, the clip's length and frame rate, and whether the model makes
 * sound. Its themes are Library › Templates' Animate records; an uncensored theme, and
 * explicit wording in a Custom instruction, need Uncensored Models.
 *
 *   input.writing = { kind: "animate", theme, instruction?, source, extend? }
 *
 * `extend` marks a continuation from a video's last frame, whose `source` is that video's prompt.
 */
import type { ModelProfile as Profile } from "../model/models.ts";
import { AssistantError } from "../providers/assistant.ts";
import { cleanPrompt, type createAssistant } from "./assistant.ts";
import { promptInstruction } from "./prompt-instructions.ts";
import { promptStyleStore } from "./prompt-styles.ts";

/** An enabled Animate theme (Library › Templates) or Custom, by id; null for a modifier or unknown id. */
export const animateTheme = (id: string, dataDir?: string) => {
  const found = promptStyleStore({ dataDir }).style("animate", id);
  return found && !found.modifier ? found : null;
};

/** An enabled Animate modifier (Library › Templates) by id; null otherwise. */
const animateModifier = (id: string) => promptStyleStore().modifier(id);

export { maxModifiers };

// Phrases that tell a video model nothing; the writer is told to leave them out. Not "cinematic",
// which MiniMax H3's own guide uses.
export const animateFiller = [...filler, "smooth", "dynamic"];

/**
 * The clip's length in seconds and frame rate from the run's input over the profile's defaults,
 * read from the control the profile runs on (as videoLength sets it); 0 when unknown.
 */
type MotionProfile = Pick<
  Profile,
  "id" | "label" | "family" | "provider" | "capabilities" | "defaults"
>;

export function animateClip(input: GenerationInput | undefined, profile?: MotionProfile) {
  const value = (key: "frames" | "fps" | "duration") =>
    Number(input?.[key]) || Number(profile?.defaults?.[key]) || 0;
  const frames = value("frames");
  const fps = value("fps");
  const seconds =
    profile?.capabilities?.duration !== true && frames && fps
      ? Math.round((frames / fps) * 10) / 10
      : value("duration");
  return { seconds, fps };
}

/**
 * How the shot fills the clip: two beats for a short clip, three for a longer one, the most
 * interesting change landing early enough to be seen, and nothing that needs more time.
 */
function pacing(seconds: number, fps = 0) {
  const order =
    "in the present tense and in order, without timestamps unless the guide asks for them";
  if (!seconds)
    return promptInstruction("animate-short", {
      order,
    });
  const beats = seconds <= 6 ? 2 : 3;
  const each = Math.round((seconds / beats) * 10) / 10;
  return promptInstruction("animate-pacing", {
    seconds,
    frameRate: fps ? ` at ${fps} fps` : "",
    beats:
      beats === 2
        ? promptInstruction("two-motion-beats", { each, order })
        : promptInstruction("three-motion-beats", { each, order }),
    payoffTime: Math.round(seconds * 0.6),
  });
}

/** Whether the profile makes sound with the picture. */
export function makesSound(profile: Pick<MotionProfile, "id" | "family" | "provider">) {
  const family = String(profile.family || "").replaceAll("-", "_");
  const entry = families[family];
  return family === "ltx2" || entry?.audio === true || isCloudProfile(profile);
}

/** How the writer knows the frame: it sees it, reads its description, or has only the prompt. */
const frameKnowledge = {
  seen: "animate-frame-seen",
  described: "animate-frame-described",
  unknown: "animate-frame-unknown",
};

type MotionInstructions = {
  profile: MotionProfile;
  guide: unknown;
  writing: ReturnType<typeof animateRequest>;
  clip?: Partial<ReturnType<typeof animateClip>>;
  known?: keyof typeof frameKnowledge;
  explicit?: boolean;
};

/**
 * The writer's instructions. The guide comes first, including its format: a wrapped profile takes
 * only the description body, one without a wrapper every section its mode lists. `known`: how the
 * writer knows the frame (frameKnowledge); `explicit`: the account holds Uncensored Models.
 */
export function animateInstructions({
  profile,
  guide,
  writing,
  clip = {},
  known = "unknown",
  explicit = false,
}: MotionInstructions) {
  const { seconds = 0, fps = 0 } = clip;
  const audio = makesSound(profile);
  const theme =
    !audio && writing.theme === "dialogue"
      ? (animateTheme("reaction") ?? animateTheme(writing.theme))
      : animateTheme(writing.theme);
  if (!theme) throw new AssistantError("Choose a known animation theme.", { status: 400 });
  // Short enough that the writer spends its words on one action rather than a list of events.
  const words = seconds ? Math.min(130, Math.max(70, Math.round(30 + 10 * seconds))) : 100;
  // About two and a half spoken words a second, leaving room for the action around them.
  const speech = Math.round(2.5 * (seconds || 6));
  const modifiers = (Array.isArray(writing.modifiers) ? writing.modifiers : [])
    .map((id) => animateModifier(id))
    .filter((modifier) => modifier !== null);
  const modifierInstructions = modifiers.length
    ? promptInstruction("animate-modifiers", {
        modifiers: modifiers.map((modifier) => modifier.instruction).join("\n"),
      })
    : "";
  return promptInstruction("animate", {
    model: profile.label || profile.id,
    precedence,
    keepDescriptions: keepDescriptions(),
    continuation: writing.extend
      ? promptInstruction("extend-existing-clip")
      : promptInstruction("start-animation"),
    frameContext: promptInstruction(frameKnowledge[known]),
    fidelity: fidelity(),
    americanEnglish,
    pacing: pacing(seconds, fps),
    lowFrameRate: fps && fps < 20 ? promptInstruction("low-frame-rate-motion", { fps }) : "",
    sound: audio
      ? promptInstruction("motion-with-sound", { speech })
      : promptInstruction("motion-without-sound"),
    filler: animateFiller.join(", "),
    sound2: audio ? " or hears" : "",
    words,
    theme: [theme.instruction, modifierInstructions].filter(Boolean).join("\n"),
    contentRule: contentRule(
      explicit || Boolean(theme.uncensored) || modifiers.some((modifier) => modifier.uncensored),
    ),
    guide: writerGuide(guide) || "(none; write a clear, specific natural-language prompt)",
  });
}

/** Room for a Custom instruction, and for Dream's, which brings its still's context and recent clips. */
const maxInstructionCharacters = 4000;

/** The request as admitted: a known theme, the instruction and the source image's prompt. */
export function animateRequest(value?: Record<string, unknown>) {
  return {
    kind: "animate" as const,
    theme: String(value?.theme || ""),
    instruction: String(value?.instruction || "")
      .trim()
      .slice(0, maxInstructionCharacters),
    source: String(value?.source || "")
      .trim()
      .slice(0, maxPromptCharacters),
    modifiers: animationModifierIds(value?.modifiers),
    ...(value?.extend === true ? { extend: true } : {}),
  };
}

/** Why the request can't be written, as { status, error }, or null; `allowed(feature)` is the account's grant. */
export function animateIssue(
  writing: ReturnType<typeof animateRequest>,
  { allowed }: { allowed: (feature: string) => boolean },
) {
  const theme = animateTheme(writing.theme);
  if (!theme) return { status: 400, error: "Choose a known animation theme." };
  if (theme.custom && !writing.instruction)
    return { status: 400, error: "Describe what should happen." };
  if (theme.uncensored && !allowed("uncensoredModels"))
    return { status: 403, error: `${theme.label} needs Uncensored access for this account.` };
  for (const id of writing.modifiers || []) {
    const modifier = animateModifier(id);
    if (!modifier) return { status: 400, error: "Choose a known animation modifier." };
    if (modifier.uncensored && !allowed("uncensoredModels"))
      return { status: 403, error: `${modifier.label} needs Uncensored access for this account.` };
  }
  return null;
}

/** A named clip's reply: the prompt, then its closing Title and Why lines (name-clip). */
export function clipName(reply: string) {
  const match = /\n\s*Title:\s*(.+?)\s*\n\s*Why:\s*(.+?)\s*$/i.exec(String(reply || ""));
  if (!match) return { text: reply };
  return {
    text: reply.slice(0, match.index),
    title: match[1].slice(0, 80),
    why: match[2].slice(0, 200),
  };
}

/**
 * Writes the motion prompt for `profile` and a `clip` ({ seconds, fps }), streaming through
 * `onThinking` and `onDelta`. `frame()` loads the frame the clip starts from ({ mime, data },
 * downscaled) and is asked only when the text model reads images; otherwise `caption()` says what
 * it shows in words. `explicit`: the account holds Uncensored Models. `story`: the chat's story and
 * the selected result's editorial context, if any. `taste`: what Prompt Writing receives of the account's
 * taste (domain/taste.ts `tasteLines`). `writer`: its prompt writer
 * (assistant.ts `writerModel`). `named` also asks for the clip's title and why (Dream's cards).
 */
export async function writeAnimatePrompt({
  engine,
  profile,
  guide,
  writing,
  clip = {},
  explicit = false,
  story = "",
  taste = [],
  writer,
  frame = async () => null,
  caption = () => "",
  named = false,
  signal,
  onThinking,
  onDelta,
}: Omit<MotionInstructions, "known"> &
  Partial<Parameters<QueueWriter>[1]> & {
    engine: Pick<
      NonNullable<ReturnType<typeof createAssistant>>,
      "chat" | "model" | "supportsVision"
    >;
    story?: string;
    taste?: string[];
    writer?: PromptWriter;
    frame?: () => Promise<ModelImage | null>;
    caption?: () => string | Promise<string>;
    named?: boolean;
  }) {
  const model = await engine.model("animate", false, writer);
  // DeepSeek can spend the whole H3 reply budget on reasoning before writing the prompt.
  const reasoningEffort =
    ["minimax_h3", "minimax-h3"].includes(profile.family || "") &&
    /^cloud\/deepseek-flash(?:-uncensored)?$/.test(model)
      ? "none"
      : undefined;

  const image = (await engine.supportsVision(writer)) ? await frame() : null;
  const description = image ? "" : String((await caption()) || "").trim();
  const known = image ? "seen" : description ? "described" : "unknown";
  const system = [
    animateInstructions({ profile, guide, writing, clip, known, explicit }),
    promptInstruction("animate-action"),
  ].join("\n");
  const reply = await engine.chat({
    call: "animate",
    model,
    reasoningEffort,
    messages: [
      {
        role: "system",
        content: named
          ? `${system}\n${promptInstruction("name-clip", { australianEnglish })}`
          : system,
      },
      {
        role: "user",
        content: userContent(
          [
            `${writing.extend ? "The clip so far was made from" : "The first frame was made from"}: ${writing.source || "(no prompt recorded)"}`,
            description ? `What the frame shows: ${description}` : "",
            story,
            ...taste,
            writing.instruction ? `Instruction: ${writing.instruction}` : "",
          ]
            .filter(Boolean)
            .join("\n"),
          image ? [image] : [],
          Boolean(image),
        ),
      },
    ],
    temperature: 0.8,
    // Reasoning models spend part of this on thinking before the prompt; H3's sections run long.
    maxTokens: 3000,
    signal,
    onThinking,
    onDelta,
  });
  const { text, title, why } = named ? clipName(reply.text) : { text: reply.text };
  const prompt = cleanPrompt(text);
  if (!prompt) throw new AssistantError("unusable reply");
  return {
    prompt,
    thinking: reply.thinking,
    model,
    ...(title ? { title } : {}),
    ...(why ? { why } : {}),
  };
}
