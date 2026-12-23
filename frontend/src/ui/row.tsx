import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";

/** A label on the left and its control or value on the right: a setting at least 44px tall on phones, or with `dense` a detail. */
export const Row = (props: {
  label: JSX.Element;
  hint?: JSX.Element;
  children?: JSX.Element;
  class?: string;
  /** On phones, the control goes under the label, selects and segmented choices full width. */
  stack?: boolean;
  /** A detail's size, as in the viewer and Dream: a muted label and its value on one small line. */
  dense?: boolean;
}) => (
  <div
    class={[
      "flex items-center justify-between gap-4",
      props.dense ? "min-h-8 py-1 text-sm" : "min-h-13 py-2 md:min-h-12",
      { "max-md:flex-col max-md:items-stretch max-md:gap-2": props.stack },
      props.class,
    ]}
  >
    <div class={props.dense ? "shrink-0 text-muted" : "min-w-0"}>
      <div class={props.dense ? undefined : "text-base md:text-sm"}>{props.label}</div>
      <Show when={props.hint}>
        <div class="text-xs text-muted">{props.hint}</div>
      </Show>
    </div>
    {/* Controls carry their own labels for screen readers; the row's label is the visible one. */}
    <div
      class={[
        props.dense
          ? "min-w-0 truncate"
          : "flex shrink-0 items-center gap-2 [&_[data-slot=stepper]>.label]:sr-only [&>[data-slot=select]]:w-72",
        {
          "max-md:w-full max-md:justify-between max-md:[&>[data-slot=select]]:flex-1 max-md:[&>[role=radiogroup]]:flex-1":
            props.stack,
        },
      ]}
    >
      {props.children}
    </div>
  </div>
);

/** Dense detail rows from label and value pairs, leaving out those without a value. */
export const Facts = (props: { rows: readonly (readonly [string, JSX.Element])[] }) => (
  <For each={props.rows}>
    {([label, value]) => (
      <Show when={value}>
        <Row dense label={label}>
          {value}
        </Row>
      </Show>
    )}
  </For>
);

/** Long text cut in the middle, so both ends stay readable. */
const middle = (text: string) =>
  text.length > 40 ? `${text.slice(0, 18)}…${text.slice(-18)}` : text;

/**
 * A setting's value as read-only text in its row, the whole of it in its tooltip. An inherited one
 * too long for a line (`Default · /models/radiance`) puts what it comes to under `Default`.
 */
export const RowValue = (props: { text: string; title?: string }) => {
  const parts = () => {
    const [lead, ...rest] = props.text.split(" · ");
    return props.text.length > 24 && rest.length && (lead === "Default" || lead === "Automatic")
      ? [lead, rest.join(" · ")]
      : [props.text];
  };
  return (
    <span
      class="flex min-w-0 flex-col text-sm text-muted md:max-w-80 md:items-end"
      title={props.title ?? props.text}
    >
      <For each={parts()}>{(part) => <span class="max-w-full truncate">{middle(part)}</span>}</For>
    </span>
  );
};
