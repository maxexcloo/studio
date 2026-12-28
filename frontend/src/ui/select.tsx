import { Select as KSelect } from "@kobalte/core/select";
import { Check, ChevronDown } from "lucide";
import { createSignal, Show } from "solid-js";

import { hosted } from "../lib/viewport";
import { useHostMenu, openHostMenu } from "./host-menu";
import { Icon } from "./icon";
import { closing, LIST_ITEM, opening } from "./menu";
import { closeFocus, useOverlay } from "./overlay";
import { scrollList } from "./scroll-list";

/**
 * An option shown by its label; a plain string is its own label. `section` heads the options from it
 * on, and `description` is one muted line under the label.
 */
export type Choice = { value: string; label: string; section?: string; description?: string };
type Group = { label: string; options: Choice[] };
const named = (o: string | Choice): Choice => (typeof o === "string" ? { value: o, label: o } : o);

const TRIGGER =
  "relative isolate inline-flex h-9 w-full touch-target items-center justify-between rounded-field bg-field py-0 ps-3 pe-8 text-sm text-field-foreground outline-none select-none no-highlight cursor-(--cursor-interactive) transition-[background-color,box-shadow] duration-(--duration-fast) ease-(--ease-smooth) motion-reduce:transition-none hover:bg-field-hover focus-visible:status-focused focus-visible:bg-(--field-focus) disabled:status-disabled pointer-coarse:pe-9";

type SelectProps = {
  value: string;
  onChange: (v: string) => void;
  options: (string | Choice)[];
  label: string;
  /** Names it for screen readers only, where the row or toolbar already says what it is. */
  hideLabel?: boolean;
  class?: string;
  disabled?: boolean;
};

export const Select = hosted ? HostedSelect : WebSelect;

/** The field alone, whose options the app shows in a menu of its own. */
function HostedSelect(props: SelectProps) {
  const options = () => props.options.map(named);
  const chosen = () => options().find((o) => o.value === props.value)?.label;
  const id = useHostMenu(() =>
    options().map((o) => ({
      ...o,
      checked: o.value === props.value,
      onSelect: () => o.value !== props.value && props.onChange(o.value),
    })),
  );
  return (
    <div data-slot="select" class={["flex min-w-0 flex-col gap-1", props.class]}>
      <Show when={!props.hideLabel}>
        <span class="label" aria-hidden="true">
          {props.label}
        </span>
      </Show>
      <button
        type="button"
        aria-haspopup="menu"
        aria-label={`${props.label}, ${chosen() ?? ""}`}
        data-host-menu={id}
        disabled={props.disabled}
        onClick={(e) => void openHostMenu(id, e.currentTarget)}
        class={TRIGGER}
      >
        <span class="min-w-0 flex-1 truncate text-start text-base text-current md:text-sm">
          {chosen()}
        </span>
        <span class="absolute inset-y-0 end-2 my-auto flex shrink-0 items-center justify-center text-field-placeholder">
          <Icon of={ChevronDown} />
        </span>
      </button>
    </div>
  );
}

function WebSelect(props: SelectProps) {
  const options = () => props.options.map(named);
  const groups = () =>
    options().reduce<(Choice | Group)[]>((out, o) => {
      const last = out.at(-1);
      if (o.section) out.push({ label: o.section, options: [o] });
      else if (last && "options" in last) last.options.push(o);
      else out.push(o);
      return out;
    }, []);
  const [open, setOpen] = createSignal(false);
  const [trigger, setTrigger] = createSignal<HTMLElement>();
  const close = () => setOpen(false);
  useOverlay(open, close);
  // Picking the current option changes nothing, so it only closes the list.
  const repick = (value: string) => value === props.value && (closing(close), close());
  return (
    <KSelect<Choice, Group>
      open={open()}
      onOpenChange={(next) => {
        if (next) opening(close);
        else closing(close);
        setOpen(next);
      }}
      value={options().find((o) => o.value === props.value)}
      onChange={(v) => v && props.onChange(v.value)}
      options={groups()}
      optionGroupChildren="options"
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
      class={["flex min-w-0 flex-col gap-1", props.class]}
      sectionComponent={(s) => (
        <KSelect.Section class="px-2 pt-1 pb-0.5 text-xs text-muted">
          {s.section.rawValue.label}
        </KSelect.Section>
      )}
      itemComponent={(item) => (
        <KSelect.Item
          item={item.item}
          onClick={() => repick(item.item.rawValue.value)}
          onKeyDown={(e: KeyboardEvent) =>
            (e.key === "Enter" || e.key === " ") && repick(item.item.rawValue.value)
          }
          class={[LIST_ITEM, "has-data-[slot=indicator]:pe-7"]}
        >
          <span class="min-w-0 flex-1">
            <KSelect.ItemLabel class="block truncate">{item.item.rawValue.label}</KSelect.ItemLabel>
            <Show when={item.item.rawValue.description}>
              <KSelect.ItemDescription class="block truncate text-xs text-muted">
                {item.item.rawValue.description}
              </KSelect.ItemDescription>
            </Show>
          </span>
          <KSelect.ItemIndicator
            data-slot="indicator"
            class="absolute end-2 top-1/2 flex size-4 shrink-0 -translate-y-1/2 items-center justify-center text-accent"
          >
            <Icon of={Check} />
          </KSelect.ItemIndicator>
        </KSelect.Item>
      )}
    >
      <KSelect.Label class={props.hideLabel ? "sr-only" : "label"}>{props.label}</KSelect.Label>
      <KSelect.Trigger ref={setTrigger} class={TRIGGER}>
        <KSelect.Value<Choice> class="min-w-0 flex-1 truncate text-start text-base text-current md:text-sm">
          {(s) => s.selectedOption()?.label}
        </KSelect.Value>
        <KSelect.Icon class="absolute inset-y-0 end-2 my-auto flex shrink-0 items-center justify-center text-field-placeholder">
          <Icon of={ChevronDown} />
        </KSelect.Icon>
      </KSelect.Trigger>
      {/* Inside a part that sets its own scheme, such as the dark viewer, the list takes it too. */}
      <KSelect.Portal
        mount={trigger()?.closest<HTMLElement>(":not(html)[data-theme]") ?? undefined}
      >
        <KSelect.Content
          onCloseAutoFocus={closeFocus}
          class="popover z-(--layer-popover) flex max-w-[min(24rem,calc(100svw-2rem))] min-w-(--kb-popper-anchor-width) flex-col overflow-y-auto overscroll-contain"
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
