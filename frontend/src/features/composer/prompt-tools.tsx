import { Check, Copy } from "lucide";
import { createSignal, Show } from "solid-js";

import { copy } from "../../lib/clipboard";
import { likePrompt } from "../../queries/composer";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { draft, updateDraft } from "./draft";
import { busy, proposal, settleProposal, stopAssistance, undoProposal } from "./proposal";

/** Typing over a proposal keeps it, as Undo no longer applies. */
export const changePrompt = (text: string) => {
  if (proposal() && text !== proposal()!.after) settleProposal();
  updateDraft({ prompt: text });
};

/** The assistant at work, with Stop, or the change it proposed, with Undo. */
export function AssistStatus(props: { class: string }) {
  return (
    <Show when={proposal() || busy()}>
      <p role="status" class={`flex shrink-0 items-center gap-2 text-xs text-muted ${props.class}`}>
        <Show
          when={busy()}
          fallback={
            <>
              <span class="min-w-0 flex-1 truncate">{proposal()!.summary}</span>
              <button type="button" onClick={undoProposal} class="font-medium text-foreground">
                Undo
              </button>
            </>
          }
        >
          <Spinner />
          <span class="min-w-0 flex-1 truncate">{busy()}</span>
          <button type="button" onClick={stopAssistance} class="font-medium text-foreground">
            Stop
          </button>
        </Show>
      </p>
    </Show>
  );
}

/** Copy for the prompt; Clear in the actions row clears the draft. */
export function PromptTools() {
  const [copied, setCopied] = createSignal(false);
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        label={copied() ? "Copied" : "Copy Prompt"}
        disabled={!draft().prompt}
        onClick={() => {
          void copy(draft().prompt);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        <Icon of={copied() ? Check : Copy} />
      </Button>
    </>
  );
}

/** Cmd or Ctrl+Enter presses the form's send button, and Cmd or Ctrl+S pins the prompt in Recent; true when one did. */
export function sendKey(e: KeyboardEvent, form: HTMLElement) {
  if (!(e.metaKey || e.ctrlKey)) return false;
  if (e.key === "Enter") form.querySelector<HTMLElement>("[data-send]")?.click();
  else if (e.key.toLowerCase() === "s" && !e.shiftKey) {
    if (draft().prompt.trim()) void likePrompt(draft().prompt.trim());
  } else return false;
  e.preventDefault();
  return true;
}
