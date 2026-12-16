import { Check, Copy } from "lucide";
import { createSignal } from "solid-js";

import { copy } from "../../lib/clipboard";
import { likePrompt } from "../../queries/composer";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { draft } from "./draft";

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
