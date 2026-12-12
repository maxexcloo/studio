import { Check, Copy } from "lucide";
import { createSignal } from "solid-js";

import { copy } from "../../lib/clipboard";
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

/** Cmd or Ctrl+Enter presses the form's send button; true when it did. */
export function sendKey(e: KeyboardEvent, form: HTMLElement) {
  if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return false;
  e.preventDefault();
  form.querySelector<HTMLElement>("[data-send]")?.click();
  return true;
}
