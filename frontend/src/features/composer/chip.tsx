import type { JSX } from "@solidjs/web";
import { Check, ChevronDown } from "lucide";
import { createContext, Show, useContext } from "solid-js";

import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Popup } from "../../ui/popup";

type ChipProps = {
  /** The popup's title and, for chips with an icon or no text, the accessible name. */
  label: string;
  /** What the chip shows; omitted for icon-only chips. */
  text?: JSX.Element;
  icon?: JSX.Element;
  active?: boolean;
  disabled?: boolean;
  /** Chips beside full-height controls, such as the actions row, match them. */
  size?: "md" | "sm";
  /** The wide popup, for pickers that browse a library; the rest share the standard width. */
  wide?: boolean;
  /** Narrows with its row, cutting its text short, rather than keeping its width. */
  shrink?: boolean;
  /** Opens a panel of controls rather than a list of choices, so it shows no ▾. */
  panel?: boolean;
  footer?: JSX.Element | ((close: () => void) => JSX.Element);
  /** Whole-list actions, in the header beside Close. */
  actions?: JSX.Element;
  children: (close: () => void) => JSX.Element;
};

/** True while the chip row has outgrown its line, so chips with an icon drop their names. */
export const CompactChips = createContext<() => boolean>(() => false);

/** A composer chip: a pill that opens its picker, anchored on desktop and a sheet on phones. */
export function Chip(props: ChipProps) {
  const compact = useContext(CompactChips);
  const named = () => !!props.text && !(props.icon && compact());
  return (
    <Popup
      title={props.label}
      untitled
      class={props.wide ? "w-224" : "w-100"}
      footer={props.footer}
      actions={props.actions}
      trigger={(p) => (
        <Button
          {...p}
          size={props.size ?? "sm"}
          variant={props.active ? "accent" : "secondary"}
          disabled={props.disabled}
          label={named() ? undefined : props.label}
          // A chip with an icon keeps its label as its name while its text comes and goes with the row's fit.
          aria-label={props.icon || !props.text ? props.label : undefined}
          class={[
            "gap-1.5 [&_svg]:size-4",
            props.shrink && named() ? "min-w-0 shrink" : "shrink-0",
          ]}
        >
          {props.icon}
          <Show when={named()}>
            <span class="min-w-0 max-w-72 truncate">{props.text}</span>
            <Show when={!props.panel}>
              <Icon of={ChevronDown} class="shrink-0 opacity-60" />
            </Show>
          </Show>
        </Button>
      )}
    >
      {props.children}
    </Popup>
  );
}

/** One row of a picker list; `on` marks the current choice. */
export function Choice(props: {
  on?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: JSX.Element;
  hint?: JSX.Element;
}) {
  return (
    <button
      type="button"
      disabled={props.disabled}
      onClick={() => props.onClick()}
      aria-pressed={props.on ? "true" : "false"}
      data-option
      class="flex min-h-9 w-full min-w-0 items-center gap-3 rounded-md px-3 py-2 text-left text-sm hover:bg-default disabled:opacity-40 data-highlighted:bg-default pointer-coarse:min-h-11"
    >
      <span class="min-w-0 flex-1">{props.children}</span>
      <Show when={props.on}>
        <Icon of={Check} class="shrink-0" />
      </Show>
      <Show when={props.hint}>
        <span class="shrink-0 text-xs text-muted tabular-nums">{props.hint}</span>
      </Show>
    </button>
  );
}
