import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";

/** An empty Dream view's words inside `Empty`: a short title, then one secondary line. */
export const Note = (props: { title: string; children?: JSX.Element }) => (
  <>
    <span class="block text-base font-medium text-foreground">{props.title}</span>
    <Show when={props.children}>
      <span class="mt-1 block">{props.children}</span>
    </Show>
  </>
);
