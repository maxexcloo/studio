import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";

import { fluid } from "../theme/motion";
import { CopyButton } from "./copy-button";

/** A titled part of an item's details, with Copy for its text, or its own action, at the right of its heading. */
export function DetailSection(props: {
  title?: string;
  /** What Copy puts on the clipboard, and its accessible name. */
  copy?: { text: string; label: string };
  action?: JSX.Element;
  children?: JSX.Element;
}) {
  return (
    <section ref={fluid} class="py-2">
      <Show when={props.title || props.copy || props.action}>
        <div class="flex min-h-8 items-center justify-between gap-2 pb-1">
          <h3 class="text-xs font-medium text-muted">{props.title}</h3>
          {props.action}
          <Show when={props.copy}>
            {(c) => <CopyButton text={c().text} label={c().label} class="-mr-2" />}
          </Show>
        </div>
      </Show>
      {props.children}
    </section>
  );
}
