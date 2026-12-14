import { Portal, type JSX } from "@solidjs/web";
import { Search, Upload } from "lucide";
import { createContext, createSignal, onSettled, Show, untrack, useContext } from "solid-js";

import type { LibraryEntry } from "../../api/types.gen";
import { desktop } from "../../lib/viewport";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { TextField } from "../../ui/text-field";

/** The fields Library's record kinds keep in `data`; each kind uses its own. */
export type RecordData = {
  actions?: string[];
  base?: string;
  compareOnOff?: boolean;
  cover?: number;
  defaults?: Record<string, string | number>;
  enabled?: boolean;
  family?: string;
  guidance?: string;
  hidden?: boolean;
  instruction?: string;
  kind?: string;
  loras?: { name: string; strength: number }[];
  model?: string;
  modifier?: boolean;
  negative?: string;
  note?: string;
  parts?: string[];
  phrase?: string;
  phrases?: Record<string, string>;
  referenceIds?: number[];
  role?: string;
  section?: string;
  source?: string;
  strength?: number;
  strengthRange?: number[];
  tags?: string[];
  triggers?: string[];
};
export const dataOf = (e: Pick<LibraryEntry, "data">) => (e.data ?? {}) as RecordData;

/** Where a phone's section toolbar goes: the Layer header, for the current section only. */
export const BarSlot = createContext<() => HTMLElement | undefined>(() => undefined);

/** Sections whose phone toolbar outgrew the header, so later visits stack it at once. */
const tooWide = new Set<string>();

/** The current section's title, which desktop toolbars lead with. */
export const SectionTitle = createContext("");

/**
 * A section's sticky top, one height in every section: on desktop the section's title, then search,
 * then the section's controls in one order: Sort, Filters, views, tools, Import & Export, New.
 */
export function Toolbar(props: {
  q: string;
  onQ: (q: string) => void;
  noun: string;
  children?: JSX.Element;
}) {
  const slot = useContext(BarSlot);
  const title = useContext(SectionTitle);
  const [open, setOpen] = createSignal(false);
  // A phone toolbar sits beside the picker where it fits, else on its own row below the header.
  const [stacked, setStacked] = createSignal(
    untrack(() => tooWide.has(props.noun)),
    {
      ownedWrite: true,
    },
  );
  let row: HTMLDivElement | undefined;
  onSettled(() => {
    if (!row) return;
    const fit = new ResizeObserver(() => {
      if (!row || row.scrollWidth <= row.clientWidth) return;
      tooWide.add(props.noun);
      setStacked(true);
    });
    fit.observe(row);
    return () => fit.disconnect();
  });
  // On phones search is an icon that takes the whole row while open or filled.
  const field = () => desktop() || open() || !!props.q;
  const bar = () => (
    <>
      <Show when={desktop() && title}>
        <h2 class="mr-2 shrink-0 pl-4 text-lg font-medium">{title}</h2>
      </Show>
      <Show
        when={field()}
        fallback={
          <Button variant="ghost" label={`Search ${props.noun}`} onClick={() => setOpen(true)}>
            <Icon of={Search} />
          </Button>
        }
      >
        <TextField
          class="min-w-0 md:max-w-64 max-md:flex-1"
          label={`Search ${props.noun}`}
          hideLabel
          placeholder={`Search ${props.noun}`}
          icon={<Icon of={Search} />}
          inputmode="search"
          autofocus={!desktop()}
          value={props.q}
          onChange={props.onQ}
          onBlur={() => setOpen(false)}
        />
      </Show>
      <Show when={desktop() || !field()}>
        <div class="contents md:ml-auto md:flex md:items-center md:gap-2">{props.children}</div>
      </Show>
    </>
  );
  return (
    <Show
      when={!desktop() && !stacked() && slot()}
      fallback={
        <div class="sticky top-0 z-(--layer-raised) -mx-(--page-inset) flex min-h-16 flex-wrap items-center gap-2 bg-background px-(--page-inset) py-3 md:bg-overlay max-md:min-h-14 max-md:py-1.5">
          {bar()}
        </div>
      }
    >
      {(el) => (
        <Portal mount={el()}>
          {/* Content wider than the slot overflows rightwards, where scrollWidth measures it. */}
          <div ref={row} class="flex min-w-0 flex-1">
            <div class={["flex items-center gap-1", field() ? "flex-1" : "ml-auto w-max"]}>
              {bar()}
            </div>
          </div>
        </Portal>
      )}
    </Show>
  );
}

/** A section's Import & Export menu: labelled groups such as Browse and Export; it hides with no items. */
export const ImportExport = (props: { items: MenuItem[] }) => (
  <Show when={props.items.length}>
    <Menu
      label="Import & Export"
      items={props.items}
      trigger={(p) => (
        <Button {...p} variant="ghost" label="Import & Export">
          <Icon of={Upload} />
        </Button>
      )}
    />
  </Show>
);
