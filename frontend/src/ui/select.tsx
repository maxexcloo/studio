import { Select as KSelect } from "@kobalte/core/select";
import { Check, ChevronDown } from "lucide";
import { createSignal } from "solid-js";

import { Icon } from "./icon";
import { closing, LIST_ITEM, opening, scrollList } from "./menu";
import { closeFocus, useOverlay } from "./overlay";

/** An option shown by its label; a plain string is its own label. */
export type Choice = { value: string; label: string };
const named = (o: string | Choice): Choice => (typeof o === "string" ? { value: o, label: o } : o);

const TRIGGER =
  "relative isolate inline-flex min-h-9 w-full items-center justify-between rounded-field bg-field py-2 ps-3 pe-8 text-sm text-field-foreground outline-none select-none no-highlight cursor-(--cursor-interactive) transition-[background-color,box-shadow] duration-(--duration-fast) ease-(--ease-smooth) motion-reduce:transition-none hover:bg-field-hover focus-visible:status-focused focus-visible:bg-(--field-focus) disabled:status-disabled pointer-coarse:min-h-11 pointer-coarse:pe-9";

export function Select(props: {
  value: string;
  onChange: (v: string) => void;
  options: (string | Choice)[];
  label: string;
  class?: string;
  disabled?: boolean;
}) {
  const options = () => props.options.map(named);
  const [open, setOpen] = createSignal(false);
  const close = () => setOpen(false);
  useOverlay(open, close);
  // Picking the current option changes nothing, so it only closes the list.
  const repick = (value: string) => value === props.value && (closing(close), close());
  return (
    <KSelect<Choice>
      open={open()}
      onOpenChange={(next) => {
        if (next) opening(close);
        else closing(close);
        setOpen(next);
      }}
      value={options().find((o) => o.value === props.value)}
      onChange={(v) => v && props.onChange(v.value)}
      options={options()}
      // Kobalte reads an empty key as no selection, so an option valued "" (Everyone, Any) needs a prefix.
      optionValue={(o) => `=${o.value}`}
      optionTextValue="label"
      disallowEmptySelection
      // Kobalte sets the current option again as the data behind the options refreshes, which would
      // report a change and close the open list.
      allowDuplicateSelectionEvents={false}
      disabled={props.disabled}
      gutter={4}
      data-slot="select"
      class={["flex flex-col gap-1", props.class]}
      itemComponent={(item) => (
        <KSelect.Item
          item={item.item}
          onClick={() => repick(item.item.rawValue.value)}
          onKeyDown={(e: KeyboardEvent) =>
            (e.key === "Enter" || e.key === " ") && repick(item.item.rawValue.value)
          }
          class={[LIST_ITEM, "has-data-[slot=indicator]:pe-7"]}
        >
          <KSelect.ItemLabel class="flex-1">{item.item.rawValue.label}</KSelect.ItemLabel>
          <KSelect.ItemIndicator
            data-slot="indicator"
            class="absolute end-2 top-1/2 flex size-4 shrink-0 -translate-y-1/2 items-center justify-center text-default-foreground"
          >
            <Icon of={Check} />
          </KSelect.ItemIndicator>
        </KSelect.Item>
      )}
    >
      <KSelect.Label class="sr-only">{props.label}</KSelect.Label>
      <KSelect.Trigger class={TRIGGER}>
        <KSelect.Value<Choice> class="min-w-0 flex-1 truncate text-start text-base text-current md:text-sm">
          {(s) => s.selectedOption()?.label}
        </KSelect.Value>
        <KSelect.Icon class="absolute inset-y-0 end-2 my-auto flex shrink-0 items-center justify-center text-field-placeholder">
          <Icon of={ChevronDown} />
        </KSelect.Icon>
      </KSelect.Trigger>
      <KSelect.Portal>
        <KSelect.Content
          onCloseAutoFocus={closeFocus}
          class="popover z-(--layer-popover) flex min-w-(--kb-popper-anchor-width) flex-col overflow-y-auto overscroll-contain data-closed:pointer-events-none motion-safe:data-expanded:animate-[popover-enter_var(--duration-base)_var(--ease-spring)] motion-safe:data-closed:animate-[popover-exit_var(--duration-fast)_var(--ease-out)_forwards]"
        >
          <KSelect.Listbox
            ref={scrollList}
            class="relative max-h-72 w-full overflow-x-clip overflow-y-auto overscroll-contain p-1 [&>*+*]:mt-1"
          />
        </KSelect.Content>
      </KSelect.Portal>
    </KSelect>
  );
}
