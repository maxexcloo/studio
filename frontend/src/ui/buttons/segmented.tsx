import { SegmentedControl } from "@kobalte/core/segmented-control";
import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";

import { follow } from "../../lib/history/link";
import { TabIndicator } from "./tab-indicator";

type Option<T> = { value: T; label: JSX.Element; title?: string };

/**
 * A segmented control: Kobalte's radio semantics drawn as a tab list. Kobalte's
 * own indicator misplaces itself in a modal that is scaling in. Given `href`, where each option is
 * a page, its segments are links: a plain click calls `onChange`, a modified or middle click opens
 * the page as the browser would.
 */
export function Segmented<T extends string>(props: {
  value: T;
  onChange: (v: T) => void;
  /** `title` names a segment that shows only an icon. */
  options: Option<T>[];
  label: string;
  class?: string;
  href?: (v: T) => string;
}) {
  const TAB =
    "tabs__tab w-auto min-w-0 flex-auto gap-1.5 px-3 max-md:px-1.5 pointer-coarse:min-w-11";
  const LABEL = "inline-flex cursor-[inherit] items-center gap-1.5 whitespace-nowrap";
  const list = (item: (o: () => Option<T>) => JSX.Element) => (
    <div class="tabs__list w-full! min-w-0!" data-orientation="horizontal">
      <TabIndicator value={props.value} values={props.options.map((o) => o.value)} />
      <For each={props.options} keyed={(o) => o.value}>
        {item}
      </For>
    </div>
  );
  return (
    <Show
      when={props.href}
      fallback={
        <SegmentedControl
          value={props.value}
          onChange={(v) => v && props.onChange(v as T)}
          aria-label={props.label}
          class={["tabs__list-container inline-flex bg-default!", props.class]}
        >
          {list((o) => (
            <SegmentedControl.Item
              value={o().value}
              title={o().title}
              class={`${TAB} has-focus-visible:status-focused`}
            >
              <SegmentedControl.ItemInput />
              {/* Only the label picks, so it stretches over the whole segment, and past it to 44px on touch. */}
              <SegmentedControl.ItemLabel
                class={`${LABEL} before:absolute before:inset-0 pointer-coarse:before:-inset-y-1.5`}
              >
                {o().label}
              </SegmentedControl.ItemLabel>
            </SegmentedControl.Item>
          ))}
        </SegmentedControl>
      }
    >
      {(href) => (
        <nav
          aria-label={props.label}
          class={["tabs__list-container inline-flex bg-default!", props.class]}
        >
          {list((o) => (
            <a
              href={href()(o().value)}
              onClick={(e) => follow(e, () => props.onChange(o().value))}
              title={o().title}
              aria-current={o().value === props.value ? "page" : undefined}
              data-selected={o().value === props.value ? "" : undefined}
              class={TAB}
            >
              <span class={LABEL}>{o().label}</span>
            </a>
          ))}
        </nav>
      )}
    </Show>
  );
}
