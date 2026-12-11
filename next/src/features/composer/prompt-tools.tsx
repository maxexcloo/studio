import { Check, Copy } from "lucide";
import { createSignal } from "solid-js";

import { copy } from "../../lib/clipboard";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { draft, updateDraft } from "./draft";
import { FieldClear } from "./field-clear";

/** Copy and Clear for the prompt alone, which Clear in the actions row doesn't do. */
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
      <FieldClear
        label="Prompt"
        value={draft().prompt}
        onChange={(prompt) => updateDraft({ prompt })}
      />
    </>
  );
}
