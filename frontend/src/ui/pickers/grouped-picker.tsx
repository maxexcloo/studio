import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, For, Show } from "solid-js";

import { SearchField } from "../fields/text-field";
import { Empty, LoadingState } from "../marks/empty";

// A picker's search field drives its list from the keyboard: typing highlights the first match,
// the arrows move the highlight and Enter picks it. Its options carry `data-option`.
type Within = { currentTarget: HTMLElement; target: EventTarget | null };

/** A picker's options, in order. */
export const options = (within: HTMLElement) => [
  ...within.querySelectorAll<HTMLElement>("[data-option]:not(:disabled)"),
];

let named = 0;
/**
 * Highlights one option, as the arrows do. Focus stays in the search field, which names the option
 * so a screen reader says it.
 */
export function highlight(within: HTMLElement, at: number) {
  const list = options(within);
  list.forEach((o, i) => {
    o.toggleAttribute("data-highlighted", i === at);
    if (o.getAttribute("role") === "option") o.setAttribute("aria-selected", String(i === at));
  });
  const field = within.querySelector("input"),
    lit = list[at];
  if (!lit) return void field?.removeAttribute("aria-activedescendant");
  lit.scrollIntoView({ block: "nearest" });
  field?.setAttribute("aria-activedescendant", (lit.id ||= `option-${++named}`));
  // One that names its list keeps it; elsewhere the picker holds both.
  if (!field?.hasAttribute("aria-controls"))
    field?.setAttribute("aria-controls", (within.id ||= `picker-${++named}`));
}

/** The frame that highlights what a search found, once it is drawn; 0 when none waits. */
let settling = 0;
const settle = (within: HTMLElement) => {
  cancelAnimationFrame(settling);
  settling = 0;
  highlight(within, 0);
};

/** Spread on the element that holds a picker's search field and its options. */
export const pickerKeys = {
  onInput: (e: Within) => {
    const within = e.currentTarget;
    cancelAnimationFrame(settling);
    settling = requestAnimationFrame(() => settle(within));
  },
  onKeyDown: (e: Within & KeyboardEvent) => {
    if (!(e.target instanceof HTMLInputElement)) return;
    // A key pressed before that frame moves on from the first match too, rather than being undone by it.
    if (settling) settle(e.currentTarget);
    const list = options(e.currentTarget);
    const at = list.findIndex((o) => o.hasAttribute("data-highlighted"));
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const by = e.key === "ArrowDown" ? 1 : -1;
      highlight(
        e.currentTarget,
        at < 0 ? (by > 0 ? 0 : list.length - 1) : (at + by + list.length) % list.length,
      );
    } else if (e.key === "Enter" && list.length) {
      e.preventDefault();
      list[Math.max(at, 0)]!.click();
    }
  },
};

/** A picker group's heading, inset as its `Choice` rows, with any `action` at its end. */
export const PickerHeading = (props: { children: string; action?: JSX.Element }) => (
  // Clipped on touch, so the action's 44px tap target stays off the rows above and below.
  <p class="flex items-center gap-2 px-3 pt-2 pb-1 text-xs text-muted pointer-coarse:overflow-clip">
    <span class="min-w-0 flex-1 truncate">{props.children}</span>
    {props.action}
  </p>
);

/** One group of a picker list: its heading, where it has one, over its `Choice` rows. */
export const PickerGroup = (props: {
  label?: string;
  action?: JSX.Element;
  children: JSX.Element;
}) => (
  <div class="-mx-3">
    <Show when={props.label}>
      {(label) => <PickerHeading action={props.action}>{label()}</PickerHeading>}
    </Show>
    {props.children}
  </div>
);

/**
 * A searchable picker list: a search field driving the keyboard (`pickerKeys`), then the
 * matching choices under their group headings, each row a `Choice`. `groups` lists the matches for
 * a query; `loading` stands in for them until the list arrives.
 */
export function GroupedPicker<T>(props: {
  /** The search's name and placeholder, such as Search Models. */
  label: string;
  groups: (q: string) => readonly (readonly [string, T[]])[];
  id: (item: T) => string;
  loading?: boolean;
  loadingLabel?: string;
  /** Shown when nothing matches. */
  empty: string;
  /** What sits beside the search, such as the model picker's Recipes. */
  beside?: JSX.Element;
  /** What ends a group's heading, such as its Select All. */
  action?: (group: readonly [string, T[]]) => JSX.Element;
  children: (item: () => T) => JSX.Element;
}) {
  const [q, setQ] = createSignal("");
  const groups = createMemo(() => props.groups(q()));
  return (
    <div class="flex flex-1 flex-col" {...pickerKeys}>
      <div class="flex items-center gap-2">
        <SearchField label={props.label} value={q()} onChange={setQ} class="min-w-0 flex-1" />
        {props.beside}
      </div>
      <Show
        when={!props.loading}
        fallback={<LoadingState compact class="flex-1" label={props.loadingLabel ?? "Loading"} />}
      >
        {/* Keyed, so typing a search keeps the rows that still match. */}
        <For
          each={groups()}
          keyed={([group]) => group}
          fallback={<Empty compact>{props.empty}</Empty>}
        >
          {(group) => (
            <PickerGroup label={group()[0]} action={props.action?.(group())}>
              <For each={group()[1]} keyed={props.id}>
                {props.children}
              </For>
            </PickerGroup>
          )}
        </For>
      </Show>
    </div>
  );
}
