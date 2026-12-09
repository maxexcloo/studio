// The prompt assistant's state: a proposal replaces the prompt in place, with a summary and Undo.
import { createSignal } from "solid-js";

import { draft, updateDraft } from "./draft";

const [proposal, setProposal] = createSignal<{
  before: string;
  after: string;
  summary: string;
} | null>(null, { ownedWrite: true });
const [busy, setBusy] = createSignal("", { ownedWrite: true });
export { busy, proposal, setBusy };

const words = (s: string) => s.match(/[\p{L}\p{N}'’-]+|[^\s\p{L}\p{N}]/gu) ?? [];
const join = (list: string[]) =>
  list
    .join(" ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/^[,.;:\s]+|[,.;:\s]+$/g, "");

/** "midday → golden hour", "+ soft grain" or "− watermark": the gist of a change. */
export function summarise(before: string, after: string) {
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

/** Puts new text in the prompt, remembering what it replaced. */
export function propose(after: string, summary = summarise(draft().prompt, after)) {
  setProposal({ before: draft().prompt, after, summary });
  updateDraft({ prompt: after });
}
export function undoProposal() {
  const p = proposal();
  if (!p) return false;
  updateDraft({ prompt: p.before });
  setProposal(null);
  return true;
}
/** Editing the proposed text keeps it; the summary and Undo go. */
export const settleProposal = () => setProposal(null);
