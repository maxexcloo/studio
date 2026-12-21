import { Show } from "solid-js";

/**
 * A model, LoRA, template or voice by its name, else its stored ID verbatim, muted in monospace so
 * an ID nothing names any more never reads as a name.
 */
export const NameOrId = (props: { name?: string; id: string }) => (
  <Show when={props.name} fallback={<span class="font-mono opacity-70">{props.id}</span>}>
    {props.name}
  </Show>
);
