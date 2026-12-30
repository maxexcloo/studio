// The steps a draft's prompt has taken on this screen, sent with it so the run's Prompt History has
// them. A change by hand is noted when the next step starts from its words.
import type { StorePromptStepInput } from "../../../api/types.gen";

export type PromptSteps = StorePromptStepInput[];
/** What made a change: which kind it is, the text model that wrote it and what it was asked for. */
export type StepMade = Pick<StorePromptStepInput, "detail" | "model" | "step">;
type Holder = { prompt: string; negative: string; history?: PromptSteps };

/** The most steps Studio takes with a prompt; the first, where it began, always stays. */
const MOST = 20;

/** A change asked for, as a step says it. */
export const shortened = (text = "") => (text.length > 300 ? `${text.slice(0, 299)}…` : text);

/** Where a run of an item's own prompt starts; Studio puts the steps that led to it in its place. */
export const askedFor = (prompt: string, negative = ""): PromptSteps | undefined =>
  prompt.trim() ? [{ step: "asked", prompt: prompt.trim(), negative: negative.trim() }] : undefined;

/** The steps that write a prompt in full, and those that only change one. */
const WRITES = ["written", "enhanced", "adapted"];
const KEEPS = ["idea", "changed", "varied", "fixed", "negative", "characters"];

/** Whether an assistant wrote the draft's prompt in full and nobody has edited it since, as Studio judges it. */
export function finished(from: Pick<Holder, "history" | "prompt">) {
  const steps = from.history ?? [];
  if (!from.prompt.trim() || steps.at(-1)?.prompt?.trim() !== from.prompt.trim()) return false;
  return WRITES.includes(steps.findLast((s) => !KEEPS.includes(s.step))?.step ?? "");
}

/** The words' steps so far, then what made them into `after`. */
export function stepped(
  from: Holder,
  made: StepMade,
  after: { prompt?: string; negative?: string },
): PromptSteps {
  const prompt = from.prompt.trim(),
    negative = from.negative.trim();
  const steps = (from.history ?? []).map((s) => ({ ...s }));
  const last = steps.at(-1);
  if (!last) {
    if (prompt) steps.push({ step: "typed", prompt, negative });
  } else if (last.prompt !== prompt || (last.negative ?? "") !== negative)
    steps.push({ step: "edited", prompt, negative });
  steps.push({
    ...made,
    prompt: (after.prompt ?? prompt).trim(),
    negative: (after.negative ?? negative).trim(),
  });
  return steps.length > MOST ? [steps[0]!, ...steps.slice(1 - MOST)] : steps;
}
