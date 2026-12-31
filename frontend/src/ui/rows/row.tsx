import type { ComponentProps, JSX } from "@solidjs/web";
import { ArrowUpRight, Library } from "lucide";
import { For, Show } from "solid-js";

import { Button } from "../buttons/button";
import { Icon } from "../marks/icon";
import { toast } from "../notices/toast";

/** A label on the left and its control or value on the right: a setting at least 44px tall on phones, or with `dense` a detail. */
// A row stacks below the width that holds its label, a select and the gap on one line: wider with
// a hint, whose one line needs the room. Its unit follows Size, as the text and select do. Stacked,
// the controls wrap, so Use Default beside a wide one takes a line of its own.
const STACK = {
  row: "@max-lg:flex-col @max-lg:items-stretch @max-lg:gap-2",
  control:
    "@max-lg:w-full @max-lg:flex-wrap @max-lg:justify-between @max-lg:[&>[data-slot=select]]:flex-1 @max-lg:[&>[role=radiogroup]]:flex-1",
};
const STACK_HINTED = {
  row: "@max-2xl:flex-col @max-2xl:items-stretch @max-2xl:gap-2",
  control:
    "@max-2xl:w-full @max-2xl:flex-wrap @max-2xl:justify-between @max-2xl:[&>[data-slot=select]]:flex-1 @max-2xl:[&>[role=radiogroup]]:flex-1",
};

export const Row = (props: {
  label: JSX.Element;
  hint?: JSX.Element;
  children?: JSX.Element;
  class?: string;
  /** Where the row is narrow (a phone, a tablet's dialog), the control goes under the label, selects and segmented choices full width. */
  stack?: boolean;
  /** A detail's size, as in the viewer and Dream: a muted label and its value on one small line. */
  dense?: boolean;
  /** Lets a dense value wrap instead of truncating, for filenames and multi-word notes. */
  wrap?: boolean;
  /** Given while the setting differs from its default, `Use Default` beside its control puts it back. */
  onDefault?: () => void;
}) => (
  // A stacking row is its own container, so it stacks by the room it has; a box either way, so a
  // card's dividers fall between its rows.
  <div class={props.stack ? "@container" : undefined}>
    <div
      class={[
        "flex items-center justify-between gap-4",
        props.dense
          ? "min-h-8 py-1 text-sm pointer-coarse:min-h-11 pointer-coarse:py-0"
          : "min-h-13 py-2 md:min-h-12",
        props.stack && (props.hint ? STACK_HINTED : STACK).row,
        props.class,
      ]}
    >
      <div class={props.dense ? "shrink-0 text-muted" : "min-w-0"}>
        <div class={props.dense ? undefined : "text-base wrap-break-word md:text-sm"}>
          {props.label}
        </div>
        <Show when={props.hint}>
          <div class="text-xs wrap-break-word text-muted">{props.hint}</div>
        </Show>
      </div>
      {/* Controls carry their own labels for screen readers; the row's label is the visible one. */}
      <div
        class={[
          props.dense
            ? props.wrap
              ? "min-w-0 text-right wrap-anywhere"
              : "min-w-0 truncate"
            : "flex min-w-0 max-w-full shrink-0 items-center gap-2 [&_[data-slot=stepper]>.label]:sr-only [&>[data-slot=select]]:w-72",
          props.stack && (props.hint ? STACK_HINTED : STACK).control,
        ]}
      >
        <UseDefault onDefault={props.onDefault} />
        {props.children}
      </div>
    </div>
  </div>
);

/** A setting's `Use Default`, shown only while it differs from its default. */
export const UseDefault = (props: { onDefault?: () => void }) => (
  <Show when={props.onDefault}>
    <Button size="sm" variant="ghost" onClick={() => props.onDefault!()}>
      Use Default
    </Button>
  </Show>
);

/** A setting that can't change here: `why` shows under the pointer, and as a notification on a press. */
export const Locked = (props: { why?: string; children: JSX.Element }) => (
  <div
    title={props.why}
    // A disabled control swallows its presses, which the row takes instead.
    class={{ "[&_:disabled]:pointer-events-none": !!props.why }}
    onClick={(e) =>
      props.why && !(e.target as Element).closest("a, button:enabled") && toast(props.why)
    }
  >
    {props.children}
  </div>
);

/** Dense detail rows from label and value pairs, leaving out those without a value. */
export const Facts = (props: { rows: readonly (readonly [string, JSX.Element])[] }) => (
  <For each={props.rows} keyed={([label]) => label}>
    {(row) => (
      <Show when={row()[1]}>
        <Row dense label={row()[0]}>
          {row()[1]}
        </Row>
      </Show>
    )}
  </For>
);

/** A detail's value that leads somewhere: its text, then an arrow. */
export const DetailLink = (props: ComponentProps<"a">) => (
  <a
    {...props}
    class="inline-flex max-w-full items-center gap-1 rounded-sm outline-none hover:underline focus-visible:status-focused pointer-coarse:min-h-11"
  >
    <span class="truncate">{props.children}</span>
    <Icon of={ArrowUpRight} class="size-3.5 shrink-0 text-muted" />
  </a>
);

/** Leads to the Library record of what a detail's row names, for administrators: an icon at the row's end, so the row keeps one line. */
export const RecordLink = (props: { href: string }) => (
  <a
    href={props.href}
    aria-label="Library Record"
    title="Library Record"
    class="-mr-1.25 grid size-6 shrink-0 place-items-center rounded-sm text-muted outline-none hover:text-foreground focus-visible:status-focused pointer-coarse:-mr-3 pointer-coarse:size-11"
  >
    <Icon of={Library} class="size-3.5 pointer-coarse:size-5" />
  </a>
);

/** Long text cut in the middle, so both ends stay readable. */
const middle = (text: string) =>
  text.length > 40 ? `${text.slice(0, 18)}…${text.slice(-18)}` : text;

/**
 * A setting's value as read-only text in its row, the whole of it in its tooltip. An inherited one
 * (`Default · /models/radiance`) puts what it comes to under `Default`, each line holding one thing.
 */
export const RowValue = (props: { text: string; title?: string }) => {
  const parts = () => {
    const [lead, ...rest] = props.text.split(" · ");
    return rest.length && (lead === "Default" || lead === "Automatic")
      ? [lead, rest.join(" · ")]
      : [props.text];
  };
  return (
    <span
      class="flex min-w-0 flex-col text-sm text-muted md:max-w-80 md:items-end"
      title={props.title ?? props.text}
    >
      <For each={parts()} keyed={false}>
        {(part) => <span class="max-w-full truncate">{middle(part())}</span>}
      </For>
    </span>
  );
};
