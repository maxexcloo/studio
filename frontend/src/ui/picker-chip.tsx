import type { JSX } from "@solidjs/web";
import { Check, ChevronDown } from "lucide";
import { createContext, Show, useContext } from "solid-js";

import { Button } from "./button";
import { CheckBox } from "./check-box";
import { Icon } from "./icon";
import { Popup } from "./popup";

type ChipProps = {
  /** The popup's title and, for chips with an icon or no text, the accessible name. */
  label: string;
  /** What the chip shows; omitted for icon-only chips. */
  text?: JSX.Element;
  icon?: JSX.Element;
  active?: boolean;
  disabled?: boolean;
  /** A plain icon button, as a field's own tools beside it are. */
  ghost?: boolean;
  /** Chips beside full-height controls, such as the actions row, match them. */
  size?: "md" | "sm";
  /** The wide popup, for pickers that browse a library: its height is fixed and its parts scroll (`picker.tsx`). */
  wide?: boolean;
  /** The narrow popup, for a short list of values. */
  narrow?: boolean;
  /** Full height as a phone's sheet, for a long list or one still loading. */
  tall?: boolean;
  /**
   * A setting with a default: the title row shows on desktop too, holding Use Default, which greys
   * out while the setting is already its default. A chip without one has no heading.
   */
  useDefault?: { differs: boolean; reset: () => void };
  /** Narrows with its row, cutting its text short, rather than keeping its width. */
  shrink?: boolean;
  /** Takes its row's spare width, its text at the start and ▾ at the end. */
  fill?: boolean;
  /** Stands for a select in a settings row, with a select's text and height (implies `fill`). */
  select?: boolean;
  /** Opens a panel of controls rather than a list of choices, so it shows no ▾. */
  panel?: boolean;
  footer?: JSX.Element | ((close: () => void) => JSX.Element);
  /** Controls on the title's row. */
  actions?: JSX.Element;
  /** Names the chip as `data-chip`, so keys can open it. */
  mark?: string;
  children: (close: () => void) => JSX.Element;
};

/** True while panel chips with an icon drop their names to stay icon-only with tooltips. */
export const CompactChips = createContext<() => boolean>(() => false);

/**
 * A popup's list of choices, its rows reaching 4px from the popup's edges on every side; on a
 * phone's sheet only the sides, under the sheet's header.
 */
export const CHOICES = "-mx-3 in-data-popover:-my-3";

/** A picker chip, as the composer's: a button that opens its picker, anchored on desktop and a sheet on phones. */
export function PickerChip(props: ChipProps) {
  const compact = useContext(CompactChips);
  const named = () => !!props.text && !(props.panel && props.icon && compact());
  return (
    <Popup
      title={props.label}
      untitled={!props.useDefault}
      class={props.wide ? "w-224" : props.narrow ? "w-64" : "w-100"}
      fill={props.wide}
      tall={props.tall || props.wide}
      footer={props.footer}
      actions={
        <Show when={props.useDefault} fallback={props.actions}>
          {(d) => <UseDefault disabled={!d().differs} onClick={d().reset} />}
        </Show>
      }
      trigger={(p) => (
        <Button
          {...p}
          size={props.size ?? (props.select ? "md" : "sm")}
          variant={props.active ? "accent" : props.ghost ? "ghost" : "secondary"}
          disabled={props.disabled}
          data-chip={props.mark}
          label={named() ? undefined : props.label}
          // A chip with an icon keeps its label as its name while its text comes and goes with the row's fit.
          aria-label={props.icon || !props.text ? props.label : undefined}
          class={[
            "gap-1.5",
            // Filling its row it reads as a select: the name 12 px in, ▾ 8 px from the end.
            props.fill || props.select
              ? "min-w-0 flex-1 ps-3 pe-2"
              : props.shrink && named()
                ? "min-w-0 shrink"
                : "shrink-0",
            props.select && "text-base font-normal md:text-sm",
          ]}
        >
          {props.icon}
          <Show when={named()}>
            <span
              class={[
                "min-w-0 truncate",
                props.fill || props.select ? "flex-1 text-left" : "max-w-72",
              ]}
            >
              {props.text}
            </span>
            <Show when={!props.panel}>
              <Icon
                of={ChevronDown}
                class={["shrink-0", props.select ? "mx-0! text-field-placeholder" : "opacity-60"]}
              />
            </Show>
          </Show>
        </Button>
      )}
    >
      {props.children}
    </Popup>
  );
}

/** One row of a picker list; `on` marks the current choice with a check at its end, or in a box where `toggle` rows turn on and off by themselves. */
export function Choice(props: {
  on?: boolean;
  toggle?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: JSX.Element;
  /** One muted line under the text, as a menu row's description. */
  description?: string;
  hint?: JSX.Element;
  /** A shape or picture before the text. */
  lead?: JSX.Element;
}) {
  return (
    <button
      type="button"
      disabled={props.disabled}
      onClick={() => props.onClick()}
      aria-pressed={props.on ? "true" : "false"}
      data-option
      class="flex min-h-9 w-full min-w-0 cursor-pointer items-center gap-3 rounded-field px-3 py-2 text-left text-sm outline-none hover:bg-default focus-visible:status-focused disabled:cursor-default disabled:opacity-40 data-highlighted:bg-default pointer-coarse:min-h-11"
    >
      {props.lead}
      <span class="min-w-0 flex-1">
        {props.children}
        <Show when={props.description}>
          <span class="block truncate text-xs text-muted">{props.description}</span>
        </Show>
      </span>
      <Show
        when={props.toggle}
        fallback={
          <Show when={props.on}>
            <Icon of={Check} class="shrink-0 text-accent" />
          </Show>
        }
      >
        <CheckBox on={!!props.on} />
      </Show>
      <Show when={props.hint}>
        <span class="shrink-0 text-xs text-muted tabular-nums">{props.hint}</span>
      </Show>
    </button>
  );
}

/** Puts a popup's settings back to the model's own, from its title row; greyed while nothing differs. */
export const UseDefault = (props: { onClick: () => void; disabled?: boolean }) => (
  <Button
    size="sm"
    variant="ghost"
    class="-mr-2"
    tone="muted"
    disabled={props.disabled}
    onClick={() => props.onClick()}
  >
    Use Default
  </Button>
);
