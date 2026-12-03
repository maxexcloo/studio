import { activeLora, loraTriggerWords } from "../../shared/profiles.ts";
// What a stacked LoRA adds to a prompt (its trigger words, leading), and the negative a profile's guide recommends.
import { cleanTriggers } from "./catalogue.ts";

type Prompting = { negative?: { effect?: string; default?: unknown } | null };

function hasTrigger(prompt: string, trigger: string) {
  const word = "[\\p{L}\\p{M}\\p{N}_]";
  const start = new RegExp(`^${word}`, "u").test(trigger) ? `(?<!${word})` : "";
  const end = new RegExp(`${word}$`, "u").test(trigger) ? `(?!${word})` : "";
  const phrase = trigger.split(/\s+/).map(RegExp.escape).join("\\s+");
  return new RegExp(`${start}${phrase}${end}`, "iu").test(prompt);
}

/**
 * A stacked LoRA's Trigger Words choice as a run, record or MCP stack keeps it: `false` for none,
 * the words switched on, or nothing for all of them (the default).
 */
export const keptTriggers = (triggers: unknown): { triggers?: false | string[] } =>
  triggers === false
    ? { triggers: false }
    : Array.isArray(triggers)
      ? { triggers: cleanTriggers(triggers) }
      : {};

/**
 * The prompt with the trigger words switched on for each enabled LoRA (all of them, or a slider's
 * one end, unless `triggers` is `false` or lists the chosen ones) at the start, in stack order, once each, skipping
 * any the prompt already says. Studio applies it once for every generation path, when it prepares
 * the run (generation-routes.ts).
 */
export function withLoraTriggers(
  prompt: unknown,
  stack: readonly Parameters<typeof loraTriggerWords>[0][] = [],
  infos: Record<string, Parameters<typeof loraTriggerWords>[1]> = {},
) {
  const text = String(prompt || "").trim();
  const lead = new Map<string, string>();
  for (const item of stack) {
    if (!activeLora(item)) continue;
    const info = infos[item.name];
    for (const trigger of loraTriggerWords(item, {
      ...info,
      triggers: cleanTriggers(info?.triggers),
    })) {
      const key = trigger.toLowerCase().replace(/\s+/g, " ");
      if (!lead.has(key) && !hasTrigger(text, trigger)) lead.set(key, trigger);
    }
  }
  return [...lead.values(), text].filter(Boolean).join(", ");
}

/**
 * The negative to fill when the caller gave none: the guide's default where its effect is
 * "recommended" and the profile takes a negative above CFG 1, plus any stacked LoRA's own negative.
 * "optional" and "none" fill nothing. Returns '' when nothing is filled.
 */
export function recommendedNegative(
  prompting: unknown,
  {
    cfg,
    takesNegative = true,
    stack = [],
    infos = {},
  }: {
    cfg?: number;
    takesNegative?: boolean;
    stack?: readonly { name: string; enabled?: boolean; strength?: number }[];
    infos?: Record<string, { negative?: unknown } | undefined>;
  } = {},
) {
  const negative = (prompting as Prompting | null | undefined)?.negative;
  if (!takesNegative || negative?.effect !== "recommended" || !(Number(cfg) > 1)) return "";
  const parts = [String(negative.default || "").trim()];
  for (const item of stack) {
    if (!activeLora(item)) continue;
    const value = infos[item.name]?.negative;
    const own = typeof value === "string" ? value.trim() : "";
    if (own) parts.push(own);
  }
  return [...new Set(parts.filter(Boolean))].join(", ");
}

/** Whether the profile's guide says it takes no negative at all. */
export const negativeUnused = (prompting: Prompting | null | undefined) =>
  prompting?.negative?.effect === "none";
