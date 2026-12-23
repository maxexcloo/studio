import { Show } from "solid-js";

/**
 * A model, LoRA, template or voice by its name, else its stored ID verbatim, muted in monospace so
 * an ID nothing names any more never reads as a name: what one item or record holds. A list of
 * many, as the gallery's Filters, reads such an ID as words instead, which the server sends.
 */
export const NameOrId = (props: { name?: string; id: string }) => (
  <Show when={props.name} fallback={<span class="font-mono opacity-70">{props.id}</span>}>
    {props.name}
  </Show>
);
