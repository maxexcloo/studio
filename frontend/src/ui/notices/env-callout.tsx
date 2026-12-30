import { Check, Copy, KeyRound, TriangleAlert } from "lucide";
import { createSignal, Show } from "solid-js";

import { Icon } from "../marks/icon";

const ENV_NAME = /\b([A-Z][A-Z0-9_]{2,})\b/;

/** Finds an environment variable name such as STUDIO_CIVITAI_API_KEY in a backend status line. */
export function extractEnvVar(text?: string): string | undefined {
  return text?.match(ENV_NAME)?.[1];
}

/**
 * Inline environment variable callout with monospace variable chip and one-click copy.
 * `tone="warning"` (default) highlights a missing or waiting key; `tone="muted"` gives an optional hint.
 */
export function EnvCallout(props: {
  name: string;
  lead?: string;
  trail?: string;
  tone?: "warning" | "muted";
  class?: string;
}) {
  const [copied, setCopied] = createSignal(false);
  const warning = () => (props.tone ?? "warning") === "warning";
  const copy = (e: MouseEvent) => {
    e.stopPropagation();
    void navigator.clipboard?.writeText(props.name).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => {},
    );
  };
  return (
    <span
      class={[
        "mt-1.5 flex flex-wrap items-center gap-1.5 rounded-sm px-2 py-1 text-xs",
        warning() ? "bg-warning-soft text-warning-soft-foreground" : "bg-default/70 text-muted",
        props.class,
      ]}
    >
      <Icon of={warning() ? TriangleAlert : KeyRound} class="size-3.5 shrink-0" />
      <Show when={props.lead}>
        <span>{props.lead}</span>
      </Show>
      <code class="rounded-xs bg-background/60 px-1.5 py-0.5 font-mono text-[0.75rem] font-medium text-foreground select-text">
        {props.name}
      </code>
      <button
        type="button"
        aria-label={copied() ? `Copied ${props.name}` : `Copy ${props.name}`}
        title={copied() ? "Copied" : `Copy ${props.name}`}
        onClick={copy}
        class="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-xs text-current opacity-80 transition hover:bg-background/60 hover:opacity-100 focus-visible:status-focused"
      >
        <Icon of={copied() ? Check : Copy} class="size-3" />
      </button>
      <Show when={props.trail}>
        <span>{props.trail}</span>
      </Show>
    </span>
  );
}
