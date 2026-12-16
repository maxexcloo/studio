import { Portal, type JSX } from "@solidjs/web";
import { Search, Upload } from "lucide";
import { createContext, createSignal, onSettled, Show, untrack, useContext } from "solid-js";

import type { LibraryEntry } from "../../api/types.gen";
import { desktop } from "../../lib/viewport";
import { isAdmin, useMe } from "../../queries/settings";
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

/** Whether this account may change a kind's records: its own presets and people, or every kind for administrators. */
export function useCanEdit() {
  const me = useMe();
  return (kind: string) => isAdmin(me) || kind === "presets" || kind === "people";
}

/** Where a phone's section toolbar goes: the Layer header, for the current section only. */
export const BarSlot = createContext<() => HTMLElement | undefined>(() => undefined);

/** Sections whose phone toolbar outgrew the header, so later visits stack it at once. */
const tooWide = new Set<string>();

/** The current section's title, which desktop toolbars lead with. */
export const SectionTitle = createContext("");

/**
 * A section's sticky top, the same in every section. Desktop puts the title and the section's New
 * (`action`) on one row, then search and the section's controls on the next, in one order: Sort,
 * Filters, views, tools, Import & Export. Phones put search, the controls and New in one row.
 */
export function Toolbar(props: {
  q: string;
  onQ: (q: string) => void;
  noun: string;
  action?: JSX.Element;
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
  const search = () => (
    <TextField
      class={desktop() ? "max-w-80 min-w-40 flex-1" : "min-w-0 flex-1"}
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
  );
  const phone = () => (
    <Show
      when={field()}
      fallback={
        <>
          <Button variant="ghost" label={`Search ${props.noun}`} onClick={() => setOpen(true)}>
            <Icon of={Search} />
          </Button>
          {props.children}
          {props.action}
        </>
      }
    >
      {search()}
    </Show>
  );
  return (
    <Show
      when={desktop()}
      fallback={
        <Show
          when={!stacked() && slot()}
          fallback={
            <div class="sticky top-0 z-(--layer-raised) -mx-(--page-inset) flex min-h-14 flex-wrap items-center gap-2 bg-background px-(--page-inset) py-1.5">
              {phone()}
            </div>
          }
        >
          {(el) => (
            <Portal mount={el()}>
              {/* Content wider than the slot overflows rightwards, where scrollWidth measures it. */}
              <div ref={row} class="flex min-w-0 flex-1">
                <div class={["flex items-center gap-1", field() ? "flex-1" : "ml-auto w-max"]}>
                  {phone()}
                </div>
              </div>
            </Portal>
          )}
        </Show>
      }
    >
      <div class="sticky top-0 z-(--layer-raised) -mx-(--page-inset) bg-overlay px-(--page-inset) pb-3">
        <div class="flex min-h-16 items-center gap-2">
          <h2 class="min-w-0 flex-1 truncate pl-4 text-lg font-medium">{title}</h2>
          {props.action}
        </div>
        <div class="flex items-center gap-2">
          {search()}
          <div class="ml-auto flex shrink-0 items-center gap-2">{props.children}</div>
        </div>
      </div>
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

/** A phrase's sections, in the order its prompt text takes; records name them by ID. */
export const PHRASE_SECTIONS = [
  { id: "subject", name: "Subject" },
  { id: "action", name: "Action" },
  { id: "setting", name: "Setting" },
  { id: "style", name: "Style" },
  { id: "light", name: "Light" },
  { id: "camera", name: "Camera" },
];
