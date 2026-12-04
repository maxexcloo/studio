// The queue's writing stage writes a variation of the selected image or set source.
import { maxPromptCharacters } from "../../shared/queue.ts";
import { replyTitle, titleRule } from "../../shared/titles.ts";
import { type ModelImage, userContent } from "../domain/model-content.ts";
import type { PromptWriter as QueueWriter } from "../domain/queue.ts";
import type { PromptWriter } from "../domain/taste.ts";
import {
  americanEnglish,
  australianEnglish,
  keepDescriptions,
  precedence,
  standalonePrompt,
  writerGuide,
} from "../domain/writing-standard.ts";
import { AssistantError } from "../providers/assistant.ts";
import { cleanPrompt, type createAssistant } from "./assistant.ts";
import { promptInstruction } from "./prompt-instructions.ts";

// The newest prompts show whole; older ones show their opening, enough to steer away from.
const shownPrompts = 12;
const olderPromptCharacters = 120;

type SetWritingRequest = Partial<Parameters<QueueWriter>[1]> & {
  engine: Pick<
    NonNullable<ReturnType<typeof createAssistant>>,
    "chat" | "model" | "supportsVision"
  >;
  profile: { id: string; label?: string };
  guide: unknown;
  title: string;
  scope?: "image";
  source: string;
  intent?: string;
  prompts: string[];
  story?: string;
  writer?: PromptWriter;
  frame?: () => Promise<ModelImage | null>;
  caption?: () => string | Promise<string>;
};

/**
 * Resolves to `{ prompt, title, thinking, model }` for one new variation of the set, written by the
 * account's prompt `writer` (assistant.ts `writerModel`); throws AssistantError.
 */
export async function writeSetPrompt({
  engine,
  profile,
  guide,
  title,
  scope,
  source,
  intent,
  prompts,
  story = "",
  writer,
  frame = async () => null,
  caption = () => "",
  signal,
  onThinking,
  onDelta,
}: SetWritingRequest) {
  const model = await engine.model("rewrite", false, writer);
  const image = scope === "image" && (await engine.supportsVision(writer)) ? await frame() : null;
  const shown = scope === "image" && !image ? String((await caption()) || "").trim() : "";
  const reply = await engine.chat({
    call: "rewrite",
    model,
    messages: [
      {
        role: "system",
        content: promptInstruction("vary-set", {
          australianEnglish,
          sourceContext:
            scope === "image"
              ? promptInstruction("vary-selected-image", { model: profile.label || profile.id })
              : promptInstruction("vary-result-set", { model: profile.label || profile.id, title }),
          sourceSubject:
            scope === "image" && (image || shown)
              ? promptInstruction("keep-image-subject")
              : promptInstruction("keep-prompt-subject"),
          typedIntent:
            scope === "image" && intent ? promptInstruction("typed-variation-intent") : "",
          precedence,
          keepDescriptions: keepDescriptions(),
          standalonePrompt: standalonePrompt(),
          americanEnglish,
          guide: writerGuide(guide) || "(none; write a clear, specific natural-language prompt)",
          titleRule,
        }),
      },
      {
        role: "user",
        content: userContent(
          [
            `Source prompt (authoritative subject and theme):\n${source}`,
            shown ? `What the selected image shows: ${shown}` : "",
            intent ? `Typed source prompt (user intent): ${intent}` : "",
            story,
            `Previous variations (avoid repetition, not subject guidance):\n${prompts
              .map((prompt, index) =>
                prompt
                  .replace(/\s+/g, " ")
                  .slice(0, index < prompts.length - shownPrompts ? olderPromptCharacters : 1000),
              )
              .map((prompt) => `- ${prompt}`)
              .join("\n")}`,
          ]
            .filter(Boolean)
            .join("\n\n"),
          image ? [image] : [],
          Boolean(image),
        ),
      },
    ],
    temperature: 1,
    maxTokens: 3000,
    signal,
    onThinking,
    onDelta,
  });
  let written: { prompt?: unknown; title?: unknown } = {};
  try {
    written = JSON.parse(/\{[\s\S]*\}/.exec(reply.text)?.[0] || "");
  } catch {
    /* Unusable; refused below. */
  }
  const prompt = cleanPrompt(String(written.prompt || "")).slice(0, maxPromptCharacters);
  if (!prompt) throw new AssistantError("unusable reply");
  const named = replyTitle(written.title);
  return {
    prompt,
    thinking: reply.thinking,
    model,
    ...(named ? { title: named } : {}),
  };
}
