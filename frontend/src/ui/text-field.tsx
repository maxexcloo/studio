import { TextField as KTextField } from "@kobalte/core/text-field";
import type { JSX } from "@solidjs/web";
import { Search, X } from "lucide";
import { createSignal, Show } from "solid-js";

import { Icon } from "./icon";

type TextFieldProps = {
  label: string;
  value: string;
  onChange?: (v: string) => void;
  placeholder?: string;
  /** The server's limit, where it has one, so typing stops there rather than failing on save. */
  maxLength?: number;
  readOnly?: boolean;
  disabled?: boolean;
  hideLabel?: boolean;
  icon?: JSX.Element;
  inputmode?: "decimal" | "numeric" | "search" | "text";
  /** `password` and `autocomplete` let the browser fill sign-in forms. */
  type?: "text" | "password" | "search";
  autocomplete?: string;
  autofocus?: boolean;
  enterkeyhint?: "enter" | "done" | "go" | "next" | "search" | "send";
  onBlur?: () => void;
  onKeyDown?: (e: KeyboardEvent) => void;
  /** A clear button at the end while there is text; `onClear` replaces emptying it. */
  clearable?: boolean;
  onClear?: () => void;
  error?: string;
  class?: string;
  ref?: (el: HTMLInputElement) => void;
  /** What the search is within, such as one model, shown in the field ahead of its text; ✕ or Backspace on an empty field removes it. */
  token?: { label: string; onRemove: () => void };
};

export function TextField(props: TextFieldProps) {
  let input: HTMLInputElement | undefined;
  const [lead, setLead] = createSignal(0, { ownedWrite: true });
  const clears = () => (!!props.clearable || !!props.onClear) && !!props.value && !props.disabled;
  const clear = () => {
    if (props.onClear) props.onClear();
    else props.onChange?.("");
    input?.focus();
  };
  return (
    <KTextField
      value={props.value}
      onChange={props.onChange}
      readOnly={props.readOnly}
      disabled={props.disabled}
      validationState={props.error ? "invalid" : "valid"}
      class={["flex w-full flex-col gap-1", props.class]}
    >
      <KTextField.Label class={["label", { "sr-only": props.hideLabel }]}>
        {props.label}
      </KTextField.Label>
      <div class="relative flex items-center">
        <Show when={props.icon}>
          <span class="pointer-events-none absolute left-3 flex text-muted">{props.icon}</span>
        </Show>
        <Show when={props.token}>
          {(token) => (
            <span
              ref={(el) => new ResizeObserver(() => setLead(el.offsetWidth)).observe(el)}
              class={[
                "absolute flex h-6 max-w-[55%] items-center rounded-sm bg-default text-sm",
                props.icon ? "left-9 pointer-coarse:left-10" : "left-2",
              ]}
            >
              <span class="truncate pl-2">{token().label}</span>
              <button
                type="button"
                aria-label={`Remove ${token().label}`}
                title={`Remove ${token().label}`}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => token().onRemove()}
                class="grid h-full w-6 shrink-0 touch-target cursor-pointer place-items-center rounded-sm text-muted outline-none hover:text-foreground focus-visible:status-focused"
              >
                <Icon of={X} class="size-3.5" />
              </button>
            </span>
          )}
        </Show>
        <KTextField.Input
          ref={(el: HTMLInputElement) => {
            input = el;
            props.ref?.(el);
          }}
          type={props.type ?? "text"}
          autocomplete={props.autocomplete}
          autofocus={props.autofocus}
          enterkeyhint={props.enterkeyhint}
          onBlur={props.onBlur}
          onKeyDown={(e: KeyboardEvent) => {
            if (e.key === "Backspace" && !props.value) props.token?.onRemove();
            props.onKeyDown?.(e);
          }}
          style={
            props.token && lead()
              ? { "padding-left": `calc(${props.icon ? "2.75rem" : "1rem"} + ${lead()}px)` }
              : undefined
          }
          inputmode={props.inputmode}
          placeholder={props.placeholder}
          maxLength={props.maxLength}
          class={[
            "field w-full read-only:opacity-70 [&::-webkit-search-cancel-button]:appearance-none",
            { "pl-9 pointer-coarse:pl-10": !!props.icon },
            { "pr-9 pointer-coarse:pr-11": clears() },
          ]}
        />
        <Show when={clears()}>
          <button
            type="button"
            aria-label="Clear"
            title="Clear"
            // Kept from taking focus, so the field's blur doesn't close what it searches.
            onPointerDown={(e) => e.preventDefault()}
            onClick={clear}
            class="absolute right-0 grid h-full w-9 place-items-center rounded-field text-muted outline-none hover:text-foreground focus-visible:status-focused pointer-coarse:w-11"
          >
            <Icon of={X} />
          </button>
        </Show>
      </div>
      <Show when={props.error}>
        <KTextField.ErrorMessage class="field-error text-xs text-danger">
          {props.error}
        </KTextField.ErrorMessage>
      </Show>
    </KTextField>
  );
}

/** A search: a search field with its icon and a clear button, named by its placeholder unless it shows another. */
export function SearchField(
  props: Pick<
    TextFieldProps,
    | "value"
    | "onChange"
    | "autofocus"
    | "disabled"
    | "onBlur"
    | "onKeyDown"
    | "onClear"
    | "class"
    | "ref"
    | "placeholder"
    | "autocomplete"
    | "token"
  > & { label: string },
) {
  return (
    <TextField
      {...props}
      inputmode="search"
      enterkeyhint="search"
      hideLabel
      clearable
      placeholder={props.placeholder ?? props.label}
      icon={<Icon of={Search} />}
    />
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
  maxLength?: number;
  readOnly?: boolean;
  inputmode?: "none" | "text" | "search";
  rows?: number;
  /** No fill or focus ring of its own, inside a composer that shows both. */
  bare?: boolean;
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
        maxLength={props.maxLength}
        inputmode={props.inputmode}
        enterkeyhint={props.enterkeyhint}
        onKeyDown={(e: KeyboardEvent) => props.onKeyDown?.(e)}
        class={[
          "field w-full resize-none leading-snug",
          { "bg-transparent! focus:ring-0!": props.bare },
          props.class,
        ]}
      />
    </KTextField>
  );
}
