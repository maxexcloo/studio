import type { Element, RootContent, Text } from "hast";
import type { createLowlight } from "lowlight";
import { createMemo, createSignal, For, Show } from "solid-js";

import { CopyButton } from "./copy-button";

import "./markdown-code.css";

type Lowlight = ReturnType<typeof createLowlight>;
// Loaded once, on the first code block; every block highlights once it has.
const [grammar, setGrammar] = createSignal<Lowlight>();
let loading: Promise<void> | undefined;
const load = () =>
  (loading ??= import("lowlight").then((m) => void setGrammar(m.createLowlight(m.common))));

/** Text highlighted in the theme's colours once its language's grammar has loaded, plain until then. */
export function Highlighted(props: {
  text: string;
  lang?: string;
  /** Still being written, so it stays plain rather than being highlighted again at each word. */
  growing?: boolean;
}) {
  void load();
  // A reply lexed again as it grows gives its earlier blocks the words they had.
  const text = createMemo(() => props.text);
  const lang = createMemo(() => (props.growing ? undefined : props.lang?.toLowerCase()));
  const tree = createMemo(() => {
    const l = grammar(),
      named = lang();
    return l && named && l.registered(named) ? l.highlight(named, text()).children : undefined;
  });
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
