import type { JSX } from "@solidjs/web";
import { Lock } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { Icon } from "../../ui/icon";

/** A copy of a list sorted A–Z by the name each item shows. */
export const byName = <T,>(items: readonly T[] | null | undefined, name: (item: T) => string) =>
  [...(items ?? [])].sort((a, b) => name(a).localeCompare(name(b)));

/** Words a key spells differently from its label. */
const WORDS: Record<string, string> = {
  api: "API",
  dir: "Directory",
  id: "ID",
  lora: "LoRA",
  loras: "LoRAs",
  mcp: "MCP",
  url: "URL",
};
/** A setting key's words as a Title Case label. */
export const keyTitle = (words: string[]) =>
  words
    .flatMap((w) => w.split("-"))
    .map((w) => WORDS[w] ?? w[0].toUpperCase() + w.slice(1))
    .join(" ");

/** A row's value set in studio.yaml: shown, never editable here. */
export const Locked = () => (
  <span class="inline-flex items-center gap-1 align-middle whitespace-nowrap">
    <Icon of={Lock} class="size-3" />
    Set in studio.yaml
  </span>
);

/** The first three, then Show More (N), so short sections stay scannable; Show Less folds them again. */
export function Preview<T>(props: {
  items: T[];
  children: (item: T) => JSX.Element;
  fallback?: JSX.Element;
  limit?: number;
}) {
  const [all, setAll] = createSignal(false);
  const limit = () => props.limit ?? 3;
  return (
    <>
      <For each={all() ? props.items : props.items.slice(0, limit())} fallback={props.fallback}>
        {(item) => props.children(item)}
      </For>
      <Show when={props.items.length > limit()}>
        <button
          class="flex min-h-12 w-full items-center text-base text-muted hover:text-foreground md:min-h-10 md:text-sm"
          aria-expanded={all() ? "true" : "false"}
          onClick={() => setAll(!all())}
        >
          {all() ? "Show Less" : `Show More (${props.items.length - limit()})`}
        </button>
      </Show>
    </>
  );
}
