import type { Element, RootContent, Text } from "hast";
import type { createLowlight } from "lowlight";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";

import { CopyButton } from "../../ui/copy-button";

type Lowlight = ReturnType<typeof createLowlight>;
let lowlight: Lowlight | undefined, loading: Promise<Lowlight> | undefined;
const load = () =>
  (loading ??= import("lowlight").then((m) => (lowlight = m.createLowlight(m.common))));

/** A code block: highlighted once its language's grammar has loaded, scrolling sideways within itself. */
export function Code(props: { text: string; lang?: string }) {
  const [grammar, setGrammar] = createSignal(lowlight);
  createEffect(
    () => props.lang,
    (lang) => {
      if (lang && !lowlight) void load().then(setGrammar);
    },
  );
  const tree = createMemo(() => {
    const l = grammar(),
      lang = props.lang?.toLowerCase();
    return l && lang && l.registered(lang) ? l.highlight(lang, props.text).children : undefined;
  });
  return (
    <div class="overflow-hidden rounded-md border border-border bg-surface">
      <div class="flex items-center justify-between pl-3 text-xs text-muted">
        <span>{props.lang}</span>
        <CopyButton text={props.text} label="Copy Code" />
      </div>
      <pre class="overflow-x-auto px-3 pb-3 text-sm">
        <code>
          <Show when={tree()} fallback={props.text}>
            {(nodes) => <Hast nodes={nodes()} />}
          </Show>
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
