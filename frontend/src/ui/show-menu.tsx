import { Button } from "./button";
import { Menu } from "./menu";

/** A toolbar's named menu at its start, as Show's: the label at the toolbar's size, its padding tight. */
export const SHOW_TRIGGER =
  "-ml-2 min-w-0 gap-1 pl-2! pr-1! text-base font-medium md:shrink-0 md:gap-1.5 md:px-2! md:text-sm";

/**
 * What a list shows, as the gallery's View: a menu at the toolbar's start naming the choice, All
 * (`""`) first. Filters keep the metadata.
 */
export const ShowMenu = (props: {
  label?: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) => (
  <Menu
    label={props.label ?? "Show"}
    placement="bottom-start"
    items={() =>
      props.options.map((o) => ({
        label: o.label,
        checked: o.value === props.value,
        onSelect: () => props.onChange(o.value),
      }))
    }
    trigger={(p) => (
      <Button {...p} variant="ghost" menu class={[SHOW_TRIGGER, "shrink-0"]}>
        <span class="truncate">
          {props.options.find((o) => o.value === props.value)?.label ?? "All"}
        </span>
      </Button>
    )}
  />
);
