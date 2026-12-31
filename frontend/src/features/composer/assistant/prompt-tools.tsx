import { lazy, Loading, Show } from "solid-js";

import { modelWait } from "../../../data/models/model-wait";
import { SHORTCUTS } from "../../../lib/keys/shortcut-keys";
import { touchOnly } from "../../../lib/screen/viewport";
import { usePreferences } from "../../../queries/account/settings";
import { Button } from "../../../ui/buttons/button";
import { Spinner } from "../../../ui/marks/empty";
import { CopyButton } from "../../../ui/notices/copy-button";
import { composer, draft, noteTyped, updateDraft } from "../draft/draft";
import { busy, proposal, settleProposal, stopAssistance, undoProposal } from "../prompt/proposal";
import { likePrompt } from "../prompt/queries";
import { cancelEdit, cancelVary, editingPrompt, iterating, varyingPrompt } from "../prompt/trail";

const ProposalReview = lazy(() =>
  import("./proposal-review").then((m) => ({ default: m.ProposalReview })),
);

/** Takes what is typed. Typing over a proposal keeps it, as Undo no longer applies. */
export const changePrompt = (text: string) => {
  noteTyped(composer.kind);
  if (proposal() && text !== proposal()!.after) settleProposal();
  updateDraft({ prompt: text });
};

/** A status line's action, overhanging the line rather than heightening it. */
const ACTION = "-my-2 -mr-2 shrink-0";

/** The assistant at work, or the model it waits on, with Stop, or the change it proposed, with Undo and post-generation review suggestions. */
export function AssistStatus(props: { class: string }) {
  return (
    <Show when={proposal() || busy()}>
      <div class={`flex shrink-0 animate-rise flex-col gap-1.5 ${props.class}`}>
        <p role="status" class="flex items-center gap-2 text-xs text-muted">
          <Show
            when={busy()}
            fallback={
              <>
                <span class="min-w-0 flex-1 truncate">{proposal()!.summary}</span>
                <Button variant="ghost" size="sm" onClick={undoProposal} class={ACTION}>
                  Undo
                </Button>
              </>
            }
          >
            <Spinner />
            <span class="min-w-0 flex-1 truncate">{modelWait() || busy()}</span>
            <Button variant="ghost" size="sm" onClick={stopAssistance} class={ACTION}>
              Stop
            </Button>
          </Show>
        </p>
        <Show when={proposal()?.review && !busy()}>
          <Loading fallback={null}>
            <ProposalReview />
          </Loading>
        </Show>
      </div>
    </Show>
  );
}

/** Says the composer holds a trail step's own prompt, or takes what to vary in one, with Cancel to go back to typing a change. */
export function EditStatus(props: { class: string }) {
  return (
    <Show when={iterating() && (editingPrompt() || varyingPrompt())}>
      <p
        role="status"
        class={`flex shrink-0 animate-rise items-center gap-2 text-xs text-muted ${props.class}`}
      >
        <span class="min-w-0 flex-1 truncate">
          {varyingPrompt() ? "Varying prompt" : "Editing prompt"}
        </span>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => (varyingPrompt() ? cancelVary() : cancelEdit())}
          class={ACTION}
        >
          Cancel
        </Button>
      </p>
    </Show>
  );
}

/** Copy for the prompt, at Recent's size; Clear in the actions row clears the draft. */
export function PromptTools() {
  return (
    <CopyButton
      text={draft().prompt}
      label="Copy Prompt"
      size="md"
      disabled={!draft().prompt}
      class="mr-0.5"
    />
  );
}

/** Whether Enter alone sends the prompt: the account's choice, on unless turned off, never without a keyboard and never in lyrics or speech. */
export function useEnterSends() {
  const preferences = usePreferences();
  return () =>
    !touchOnly && composer.kind !== "audio" && (preferences.data?.enterToGenerate ?? true);
}

/** Generate's keys as the shortcut list writes them, the one its tooltip names first. */
export const generateKeys = (enter: boolean) =>
  enter ? `Enter or ${SHORTCUTS.Composer.generate.keys}` : SHORTCUTS.Composer.generate.keys;

/**
 * Cmd or Ctrl+Enter presses the form's send button, as does Enter alone in a prompt where `enter`
 * says so (Shift+Enter makes a new line), and Cmd or Ctrl+S pins the prompt in Recent; true when
 * one did.
 */
export function sendKey(e: KeyboardEvent, form: HTMLElement, enter: boolean) {
  if (e.isComposing) return false;
  const mod = e.metaKey || e.ctrlKey;
  const plain =
    enter &&
    !mod &&
    !e.shiftKey &&
    !e.altKey &&
    e.target instanceof HTMLTextAreaElement &&
    form.contains(e.target);
  if (e.key === "Enter" && (mod || plain)) form.querySelector<HTMLElement>("[data-send]")?.click();
  else if (mod && e.key.toLowerCase() === "s" && !e.shiftKey) {
    if (draft().prompt.trim()) void likePrompt(draft().prompt.trim(), composer.kind);
  } else return false;
  e.preventDefault();
  return true;
}
