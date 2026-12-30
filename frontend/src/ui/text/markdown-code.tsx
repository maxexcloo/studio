import type { Element, RootContent, Text } from "hast";
import { createEffect, createMemo, For, Show } from "solid-js";

import { CopyButton } from "../notices/copy-button";
import { highlight, loaded, loadGrammar } from "./markdown-grammars";

import "./markdown-code.css";

/** Text highlighted in the theme's colours once its language's grammar has loaded, plain until then. */
export function Highlighted(props: {
  text: string;
  lang?: string;
  /** Still being written, so it stays plain rather than being highlighted again at each word. */
  growing?: boolean;
}) {
  // A reply lexed again as it grows gives its earlier blocks the words they had.
  const text = createMemo(() => props.text);
  const lang = createMemo(() => props.lang?.toLowerCase());
  createEffect(lang, (l) => void loadGrammar(l));
  // On its own, so another block's language arriving highlights nothing again.
  const ready = createMemo(() => !props.growing && loaded(lang()));
  const tree = createMemo(() => (ready() ? highlight(lang()!, text()) : undefined));
  return (
    <Show when={tree()} fallback={text()}>
      {(nodes) => <Hast nodes={nodes()} />}
    </Show>
  );
}

/** A code block: highlighted once its language's grammar has loaded, scrolling sideways within itself. */
export function Code(props: { text: string; lang?: string; growing?: boolean }) {
  return (
    <div class="overflow-hidden rounded-md border border-border bg-surface">
      <div class="flex items-center justify-between pl-3 text-xs text-muted">
        <span>{props.lang}</span>
        <CopyButton text={props.text} label="Copy Code" />
      </div>
      <pre class="overflow-x-auto px-3 pb-3 text-sm">
        <code>
          <Highlighted text={props.text} lang={props.lang} growing={props.growing} />
        </code>
      </pre>
    </div>
  );
}

/** Highlighted code as spans with the grammar's classes, never as HTML. */
function Hast(props: { nodes: RootContent[] }) {
  return (
    <For each={props.nodes} keyed={false}>
      {(n) => (
        <Show
          when={n().type === "element" && (n() as Element)}
          fallback={(n() as Text).value ?? null}
        >
          {(el) => (
            <span class={((el().properties.className as string[] | undefined) ?? []).join(" ")}>
              <Hast nodes={el().children} />
            </span>
          )}
        </Show>
      )}
    </For>
  );
}
