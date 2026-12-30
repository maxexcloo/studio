import { createEffect, createSignal, untrack } from "solid-js";

import { words } from "../../../lib/values/format";
import { TextField } from "../../../ui/fields/text-field";

/** Comma-separated words held as typed so commas and spaces stay while editing. */
export function CommaField(props: {
  label: string;
  values?: string[];
  onChange: (values: string[]) => void;
}) {
  const [text, setText] = createSignal(untrack(() => (props.values ?? []).join(", ")));
  createEffect(
    () => (props.values ?? []).join(", "),
    (next) => {
      if (words(untrack(text), ",").join(", ") !== next) setText(next);
    },
  );
  return (
    <TextField
      label={props.label}
      placeholder="Comma-separated"
      value={text()}
      onChange={(v) => {
        setText(v);
        props.onChange(words(v, ","));
      }}
    />
  );
}
