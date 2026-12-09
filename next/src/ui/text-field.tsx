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
  class?: string;
}) {
  return (
    <KTextField
      value={props.value}
      onChange={props.onChange}
      readOnly={props.readOnly}
      class={["textfield w-full", props.class]}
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
          inputmode={props.inputmode}
          placeholder={props.placeholder}
          class={["input w-full read-only:opacity-70", { "pl-9": !!props.icon }]}
        />
      </div>
    </KTextField>
  );
}

/** A text area that grows with its text. */
export function TextArea(props: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  rows?: number;
  class?: string;
  onKeyDown?: (e: KeyboardEvent) => void;
  onFocus?: () => void;
  ref?: (el: HTMLTextAreaElement) => void;
  enterkeyhint?: "send" | "enter";
}) {
  return (
    <KTextField value={props.value} onChange={props.onChange} class="textfield w-full">
      <KTextField.Label class="sr-only">{props.label}</KTextField.Label>
      <KTextField.TextArea
        ref={props.ref}
        onFocus={() => props.onFocus?.()}
        autoResize
        rows={props.rows ?? 2}
        placeholder={props.placeholder}
        enterkeyhint={props.enterkeyhint}
        onKeyDown={(e: KeyboardEvent) => props.onKeyDown?.(e)}
        class={["textarea w-full resize-none leading-snug", props.class]}
      />
    </KTextField>
  );
}
