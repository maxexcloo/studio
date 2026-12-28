import { For } from "solid-js";

import { wordDiff } from "../lib/word-diff";

/** A text's new words against its old, removed words struck. */
export const Words = (props: { before: string; after: string }) => (
  <For each={wordDiff(props.before, props.after)} keyed={false}>
    {(part) => (
      <span
        class={{
          "mr-1 text-muted line-through": part().op === "del",
          "rounded-xs bg-foreground/15": part().op === "add",
        }}
      >
        {part().text}
      </span>
    )}
  </For>
);
