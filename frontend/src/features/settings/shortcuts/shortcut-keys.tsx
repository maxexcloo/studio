import { For } from "solid-js";

import { keyName } from "../../../lib/keys/shortcuts";

/** One key cap per alternative of a registered shortcut's keys. */
export const Keys = (props: { keys: string }) => (
  <span class="flex gap-1">
    <For
      each={props.keys
        .replace("1 or 2 or 3 or 4 or 5 or 6 or 7 or 8 or 9", "1 – 9")
        .split(/(?<=\S) or /)}
    >
      {(k) => (
        <kbd class="inline-flex h-6 items-center rounded-lg bg-default px-2 text-sm font-medium whitespace-nowrap text-muted">
          {keyName(k)}
        </kbd>
      )}
    </For>
  </span>
);
