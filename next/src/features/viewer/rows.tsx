import { Check, Copy } from "lucide";
import { createSignal, Show } from "solid-js";

import { copy } from "../../lib/clipboard";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";

export const ready = <T,>(q: { isSuccess: boolean; data: T | undefined }) =>
  q.isSuccess ? q.data : undefined;

/** A button that copies and shows a check in place for a moment. */
export function CopyButton(props: { text: string; label: string; children?: unknown }) {
  const [done, setDone] = createSignal(false);
  const run = () => {
    void copy(props.text);
    setDone(true);
    setTimeout(() => setDone(false), 1200);
  };
  return (
    <Button
      size="sm"
      variant="ghost"
      class="-mr-2 tabular-nums"
      aria-label={props.label}
      onClick={run}
    >
      {props.children as never}
      <Icon of={done() ? Check : Copy} class="size-3.5" />
    </Button>
  );
}

export const Row = (props: { label: string; children: unknown }) => (
  <div class="flex min-h-8 items-center justify-between gap-4 py-1 text-sm">
    <span class="shrink-0 text-muted">{props.label}</span>
    <span class="min-w-0 truncate text-right">{props.children as never}</span>
  </div>
);
export const Section = (props: { title?: string; children: unknown }) => (
  <section class="py-2">
    <Show when={props.title}>
      <h3 class="pb-1 text-xs font-medium text-muted">{props.title}</h3>
    </Show>
    {props.children as never}
  </section>
);
