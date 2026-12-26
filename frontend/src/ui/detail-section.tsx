import type { JSX } from "@solidjs/web";
import { ChevronDown } from "lucide";
import { createSignal, Show, untrack } from "solid-js";

import { fluid } from "../theme/motion";
import { CopyButton } from "./copy-button";
import { Icon } from "./icon";
import { Reveal } from "./reveal";

/** A titled part of an item's details, with Copy for its text, or its own action, at the right of its heading. */
export function DetailSection(props: {
  title?: string;
  /** Short muted summary shown beside the heading when folded. */
  summary?: string;
  /** What Copy puts on the clipboard, and its accessible name. */
  copy?: { text: string; label: string };
  action?: JSX.Element;
  /** Gives the section its own subtle card surface for clearer visual grouping. */
  card?: boolean;
  /** Lets the heading fold and unfold the section's body. */
  collapsible?: boolean;
  /** Initial state when `collapsible` (defaults to open). */
  defaultOpen?: boolean;
  children?: JSX.Element;
}) {
  const [open, setOpen] = createSignal(untrack(() => props.defaultOpen ?? true));
  const folds = () => !!props.collapsible && !!props.title;
  return (
    <section
      ref={fluid()}
      class={[
        "group/section",
        props.card ? "rounded-lg bg-(--card-surface) px-3.5 py-2.5" : "py-2",
      ]}
    >
      <Show when={props.title || props.copy || props.action}>
        <div
          class={[
            "flex min-h-7 items-center justify-between gap-2",
            (!folds() || open()) && "pb-1.5",
          ]}
        >
          <Show
            when={folds()}
            fallback={<h3 class="text-xs font-semibold text-muted">{props.title}</h3>}
          >
            <h3 class="min-w-0 flex-1 text-xs font-semibold text-muted">
              <button
                type="button"
                aria-expanded={open() ? "true" : "false"}
                onClick={() => setOpen((o) => !o)}
                class="-my-1 flex min-h-7 w-full cursor-pointer items-center gap-1.5 rounded-sm py-1 text-left outline-none hover:text-foreground focus-visible:status-focused pointer-coarse:min-h-11"
              >
                <Icon
                  of={ChevronDown}
                  class={[
                    "size-3.5 shrink-0 text-muted transition-transform duration-(--duration-fast) ease-(--ease-out)",
                    !open() && "-rotate-90",
                  ]}
                />
                <span class="shrink-0">{props.title}</span>
                <Show when={!open() && props.summary}>
                  <span class="min-w-0 truncate font-normal text-muted/80 tabular-nums">
                    · {props.summary}
                  </span>
                </Show>
              </button>
            </h3>
          </Show>
          {props.action}
          <Show when={props.copy}>
            {(c) => (
              <CopyButton
                text={c().text}
                label={c().label}
                class="-mr-2 opacity-60 transition-opacity group-hover/section:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
              />
            )}
          </Show>
        </div>
      </Show>
      <Show when={folds()} fallback={props.children}>
        <Reveal when={open()}>{props.children}</Reveal>
      </Show>
    </section>
  );
}
