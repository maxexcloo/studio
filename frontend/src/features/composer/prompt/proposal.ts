// The prompt assistant's state: a proposal replaces the prompt in place, with a summary and Undo.
import { createSignal, snapshot } from "solid-js";

import type { AssistantDraft } from "../../../api/types.gen";
import { undoable } from "../../../ui/notices/undo";
import { aspectOf } from "../../models/profile";
import { changeDraft, composer, type Draft, draft, type Kind } from "../draft/draft";
import { type PromptSteps, stepped, type StepMade } from "../draft/prompt-steps";

let nextProposal = 0;
const [proposal, setProposal] = createSignal<{
  id: number;
  after: string;
  summary: string;
  /** Puts back the prompt and all that changed with it. */
  undo: () => void;
  /** True when an assistant wrote this prompt, so Studio offers post-generation review suggestions. */
  review: boolean;
} | null>(null);
const [busy, setBusy] = createSignal("");
// The last Enhance preview: while the prompt still says it, it's sent as written.
const [preview, setPreview] = createSignal("");
export { busy, proposal, setBusy };

let controller: AbortController | undefined;
/** A signal for the assistant request now running, which Stop Assistance ends. */
const assistSignal = () => (controller = new AbortController()).signal;
export const stopAssistance = () => controller?.abort();
/** Runs a request that Stop Assistance may end; a stopped one answers nothing. */
export async function stoppable<T>(request: (signal: AbortSignal) => Promise<T>) {
  try {
    return await request(assistSignal());
  } catch (e) {
    if (controller?.signal.aborted) return undefined;
    throw e;
  }
}
export const previewed = () => !!preview() && draft().prompt.trim() === preview();

const words = (s: string) => s.match(/[\p{L}\p{N}'’-]+|[^\s\p{L}\p{N}]/gu) ?? [];
const join = (list: string[]) =>
  list
    .join(" ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/^[,.;:\s]+|[,.;:\s]+$/g, "");

/** "midday → golden hour", "+ soft grain" or "− watermark": the gist of a change. */
function summarise(before: string, after: string) {
  const a = words(before),
    b = words(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start].toLowerCase() === b[start].toLowerCase())
    start++;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a.at(-1 - end)!.toLowerCase() === b.at(-1 - end)!.toLowerCase()
  )
    end++;
  const removed = join(a.slice(start, a.length - end)),
    added = join(b.slice(start, b.length - end));
  const clip = (s: string) => (s.length > 36 ? `${s.slice(0, 35)}…` : s);
  if (removed && added) return `${clip(removed)} → ${clip(added)}`;
  return added ? `+ ${clip(added)}` : removed ? `− ${clip(removed)}` : "No change";
}

type ProposeOptions = {
  /** The output whose draft it changes, where another may have opened since it was asked for. */
  kind?: Kind;
  summary?: string;
  enhanced?: boolean;
  negative?: string;
  /** What else changes with the prompt, such as a template's size. */
  settings?: Partial<Draft>;
  /** What wrote it, for its Prompt History; without one the prompt starts afresh. */
  made?: StepMade;
  /** The steps it took before it came here, for one written elsewhere. */
  history?: PromptSteps;
  /** True when an assistant wrote this prompt, so Studio offers post-generation review suggestions. */
  review?: boolean;
};

/**
 * Puts new text in the prompt, with any negative prompt and settings that come with it, as one
 * change to undo; `enhanced` marks an Enhance preview.
 */
export function propose(after: string, options: ProposeOptions | string = {}) {
  const opts = typeof options === "string" ? { summary: options } : options;
  const { kind = composer.kind } = opts,
    from = snapshot(composer[kind]);
  let history = opts.history ?? (opts.made && stepped(from, opts.made, { prompt: after }));
  if (opts.made && opts.negative)
    history = stepped(
      { prompt: after, negative: from.negative, history },
      { step: "negative", model: opts.made.model },
      { negative: opts.negative },
    );
  setProposal({
    id: ++nextProposal,
    after,
    summary: opts.summary ?? summarise(from.prompt, after),
    review: opts.review ?? true,
    undo: changeDraft(
      {
        ...opts.settings,
        prompt: after,
        history,
        ...(opts.negative && { negative: opts.negative }),
      },
      kind,
    ),
  });
  setPreview(opts.enhanced ? after.trim() : "");
}
/**
 * What an asked-for change sets on the draft: the settings Studio lets a change patch, and the
 * shape of a template made for one screen. One Undo takes it all back.
 */
export function applyPatch(
  { patch = {}, size = "", aspect }: Pick<AssistantDraft, "aspect" | "patch" | "size">,
  options?: Pick<ProposeOptions, "enhanced" | "kind" | "made" | "review" | "summary">,
) {
  const set: Partial<Draft> = {};
  const [w = 0, h = 0] = size.split("x").map(Number);
  if (w && h) Object.assign(set, { size, aspect: aspectOf(w, h) });
  else if (aspect) Object.assign(set, { size: "", aspect });
  if (typeof patch.negative_prompt === "string") set.negative = patch.negative_prompt;
  if (typeof patch.seed === "number" || typeof patch.seed === "string")
    set.seed = String(patch.seed);
  if (typeof patch.sampler === "string") set.sampler = patch.sampler;
  if (typeof patch.scheduler === "string") set.scheduler = patch.scheduler;
  if (typeof patch.prompt === "string") {
    // One written with the prompt is a step of its Prompt History.
    const { negative, ...settings } = set;
    propose(patch.prompt, { ...options, negative, settings: negative ? settings : set });
  } else if (Object.keys(set).length) undoable("Settings changed", changeDraft(set, options?.kind));
}
export function undoProposal() {
  const p = proposal();
  if (!p) return false;
  p.undo();
  setProposal(null);
  return true;
}
/** Editing the proposed text keeps it; the summary and Undo go. */
export const settleProposal = () => setProposal(null);
