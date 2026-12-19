import { TextField as KTextField } from "@kobalte/core/text-field";
import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";

export function TextField(props: {
  label: string;
  value: string;
  onChange?: (v: string) => void;
  placeholder?: string;
  readOnly?: boolean;
  hideLabel?: boolean;
  icon?: JSX.Element;
  inputmode?: "numeric" | "search" | "text";
  /** `password` and `autocomplete` let the browser fill sign-in forms. */
  type?: "text" | "password";
  autocomplete?: string;
  autofocus?: boolean;
  onBlur?: () => void;
  error?: string;
  class?: string;
  ref?: (el: HTMLInputElement) => void;
}) {
  return (
    <KTextField
      value={props.value}
      onChange={props.onChange}
      readOnly={props.readOnly}
      validationState={props.error ? "invalid" : "valid"}
      class={["flex w-full flex-col gap-1", props.class]}
    >
      <KTextField.Label class={["label", { "sr-only": props.hideLabel }]}>
        {props.label}
      </KTextField.Label>
      <div class="relative flex items-center">
        <Show when={props.icon}>
          <span class="pointer-events-none absolute left-3 text-muted [&_svg]:size-4">
            {props.icon}
          </span>
        </Show>
        <KTextField.Input
          ref={props.ref}
          type={props.type ?? "text"}
          autocomplete={props.autocomplete}
          autofocus={props.autofocus}
          onBlur={props.onBlur}
          inputmode={props.inputmode}
          placeholder={props.placeholder}
          class={["field w-full read-only:opacity-70", { "pl-9": !!props.icon }]}
        />
      </div>
      <Show when={props.error}>
        <KTextField.ErrorMessage class="field-error text-xs text-danger">
          {props.error}
        </KTextField.ErrorMessage>
      </Show>
    </KTextField>
  );
}

// Engines without `field-sizing` measure the text on every change instead.
const sized = CSS.supports("field-sizing", "content");

/** A text area that grows with its text, from `rows` lines. */
export function TextArea(props: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  readOnly?: boolean;
  inputmode?: "none" | "text" | "search";
  rows?: number;
  class?: string;
  onKeyDown?: (e: KeyboardEvent) => void;
  ref?: (el: HTMLTextAreaElement) => void;
  enterkeyhint?: "send" | "enter";
}) {
  return (
    // In a row it takes the room its neighbours leave, however long an unbroken line.
    <KTextField
      value={props.value}
      onChange={props.onChange}
      readOnly={props.readOnly}
      class="flex w-full min-w-0 flex-1 flex-col gap-1"
    >
      <KTextField.Label class="sr-only">{props.label}</KTextField.Label>
      <KTextField.TextArea
        ref={props.ref}
        autoResize={!sized}
        rows={props.rows ?? 2}
        style={{ "--rows": props.rows ?? 2 }}
        placeholder={props.placeholder}
        inputmode={props.inputmode}
        enterkeyhint={props.enterkeyhint}
        onKeyDown={(e: KeyboardEvent) => props.onKeyDown?.(e)}
        class={["field w-full resize-none leading-snug", props.class]}
      />
    </KTextField>
  );
}
