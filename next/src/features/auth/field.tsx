import { TextField } from "@kobalte/core/text-field";
import { Show } from "solid-js";

/** A labelled input for forms the browser should fill: names and passwords. ui/TextField has no type or autocomplete. */
export function Field(props: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: "text" | "password";
  autocomplete?: string;
  error?: string;
  placeholder?: string;
  autofocus?: boolean;
}) {
  return (
    <TextField
      value={props.value}
      onChange={props.onChange}
      validationState={props.error ? "invalid" : "valid"}
      class="textfield w-full"
    >
      <TextField.Label class="label">{props.label}</TextField.Label>
      <TextField.Input
        type={props.type ?? "text"}
        autocomplete={props.autocomplete}
        placeholder={props.placeholder}
        autofocus={props.autofocus}
        class="input w-full text-base md:text-sm"
      />
      <Show when={props.error}>
        <TextField.ErrorMessage class="field-error text-xs text-danger">
          {props.error}
        </TextField.ErrorMessage>
      </Show>
    </TextField>
  );
}
