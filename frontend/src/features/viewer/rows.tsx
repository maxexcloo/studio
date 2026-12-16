import { Show } from "solid-js";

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
