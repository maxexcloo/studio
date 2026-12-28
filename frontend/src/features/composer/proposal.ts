// The prompt assistant's state: a proposal replaces the prompt in place, with a summary and Undo.
import { createSignal, snapshot } from "solid-js";

import { draft, updateDraft } from "./draft";
import { type PromptSteps, stepped, type StepMade } from "./prompt-steps";

let nextProposal = 0;
const [proposal, setProposal] = createSignal<{
  id: number;
  before: string;
  historyBefore?: PromptSteps;
  after: string;
  summary: string;
  /** The negative prompt it replaced, when the proposal wrote one. */
  negativeBefore?: string;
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

export type ProposeOptions = {
  summary?: string;
  enhanced?: boolean;
  negative?: string;
  /** What wrote it, for its Prompt History; without one the prompt starts afresh. */
  made?: StepMade;
  /** True when an assistant wrote this prompt, so Studio offers post-generation review suggestions. */
  review?: boolean;
};

/**
 * Puts new text in the prompt, and any negative prompt in its field, remembering what they
 * replaced; `enhanced` marks an Enhance preview.
 */
export function propose(after: string, options: ProposeOptions | string = {}) {
  const opts = typeof options === "string" ? { summary: options } : options;
  const from = snapshot(draft());
  let history = opts.made && stepped(from, opts.made, { prompt: after });
  if (opts.made && opts.negative)
    history = stepped(
      { prompt: after, negative: from.negative, history },
      { step: "negative", model: opts.made.model },
      { negative: opts.negative },
    );
  setProposal({
    id: ++nextProposal,
    before: from.prompt,
    historyBefore: from.history,
    after,
    summary: opts.summary ?? summarise(draft().prompt, after),
    review: opts.review ?? true,
    ...(opts.negative && { negativeBefore: draft().negative }),
  });
  setPreview(opts.enhanced ? after.trim() : "");
  updateDraft({ prompt: after, history, ...(opts.negative && { negative: opts.negative }) });
}
export function undoProposal() {
  const p = proposal();
  if (!p) return false;
  updateDraft({
    prompt: p.before,
    history: p.historyBefore,
    ...(p.negativeBefore !== undefined && { negative: p.negativeBefore }),
  });
  setProposal(null);
  return true;
}
/** Editing the proposed text keeps it; the summary and Undo go. */
export const settleProposal = () => setProposal(null);
