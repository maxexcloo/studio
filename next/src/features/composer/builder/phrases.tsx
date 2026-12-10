import { X } from "lucide";
import { For } from "solid-js";

import { Icon } from "../../../ui/icon";
import { dataTrue } from "../../../ui/state";
import { has, toggle } from "./segments";

const chip =
  "toggle-button toggle-button--default min-h-9 rounded-full! px-3 text-sm data-[selected=true]:bg-foreground! data-[selected=true]:text-background! max-md:min-h-11";

/** Phrase chips: pressed when the prompt holds the phrase; a tap adds or removes it. */
export function Phrases(props: { phrases: string[]; label: string }) {
  return (
    <div role="group" aria-label={props.label} class="flex flex-wrap gap-1.5">
      <For each={props.phrases}>
        {(p) => (
          <button
            type="button"
            aria-pressed={has(p) ? "true" : "false"}
            data-selected={dataTrue(has(p))}
            onClick={() => toggle(p)}
            class={chip}
          >
            {p}
          </button>
        )}
      </For>
    </div>
  );
}

/** A phrase that is in the prompt, with a remove button. */
export function Placed(props: { phrase: string }) {
  return (
    <button
      type="button"
      aria-label={`Remove ${props.phrase}`}
      onClick={() => toggle(props.phrase)}
      class={`${chip} max-w-full min-w-0 gap-1`}
      data-selected="true"
    >
      <span class="truncate">{props.phrase}</span>
      <Icon of={X} class="size-3.5 shrink-0 opacity-70" />
    </button>
  );
}
