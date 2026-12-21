import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";

/** A run or comparison in the gallery: its cover, then the title and details, with any actions at the end of the caption. */
export function Card(props: {
  cover: JSX.Element;
  title: JSX.Element;
  details: JSX.Element[];
  trailing?: JSX.Element;
  onOpen: () => void;
  label: string;
}) {
  return (
    <div class="group space-y-2">
      <button
        type="button"
        aria-label={props.label}
        onClick={() => props.onOpen()}
        class="block w-full cursor-pointer rounded-md text-left outline-none focus-visible:status-focused"
      >
        {props.cover}
      </button>
      <div class="flex items-start justify-between gap-1 px-0.5">
        <div class="min-w-0">
          <p class="truncate text-sm font-medium">{props.title}</p>
          <For each={props.details}>{(d) => <p class="truncate text-xs text-muted">{d}</p>}</For>
        </div>
        <Show when={props.trailing}>{props.trailing}</Show>
      </div>
    </div>
  );
}
