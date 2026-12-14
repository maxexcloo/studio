import { Portal, type JSX } from "@solidjs/web";
import { Ellipsis, Search, Upload } from "lucide";
import { createContext, createSignal, For, onSettled, Show, untrack, useContext } from "solid-js";

import { thumbUrl } from "../../api/media";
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
        <h2 class="mr-2 shrink-0 text-lg font-medium">{title}</h2>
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

/** A list's heading: its count, with any note at the right. */
export const Heading = (props: { children: JSX.Element; action?: JSX.Element }) => (
  <div class="flex min-h-8 items-end justify-between gap-3 px-4 pt-3 pb-2">
    <h3 class="text-xs text-muted">{props.children}</h3>
    {props.action}
  </div>
);

/** A list row: thumbnail, name with its flags, a detail line, then trailing controls and the row menu. */
export function RecordRow(props: {
  name: string;
  flags?: string[];
  meta: JSX.Element;
  onOpen?: () => void;
  trailing?: JSX.Element;
  menu: MenuItem[];
  /** A media ID shown as the row's thumbnail. */
  compareOnOff?: boolean;
  cover?: number;
  dim?: boolean;
}) {
  return (
    <div class={["flex min-h-16 items-center gap-3 py-2", { "opacity-60": props.dim }]}>
      <button
        class="flex min-h-11 min-w-0 flex-1 items-center gap-3 text-left"
        onClick={() => props.onOpen?.()}
        disabled={!props.onOpen}
      >
        <Show when={props.cover}>
          {(id) => (
            <img
              src={thumbUrl({ id: id() })}
              alt=""
              loading="lazy"
              class="size-10 shrink-0 rounded-md object-cover"
            />
          )}
        </Show>
        <span class="min-w-0 flex-1">
          <span class="flex items-center gap-2">
            <span class="truncate text-base md:text-sm">{props.name}</span>
            <For each={props.flags}>
              {(f) => <span class="chip chip--sm chip--default shrink-0">{f}</span>}
            </For>
          </span>
          <span class="block truncate text-xs text-muted">{props.meta}</span>
        </span>
      </button>
      {props.trailing}
      <Menu
        label={`${props.name} Actions`}
        trigger={(p) => (
          <Button {...p} variant="ghost" label={`More for ${props.name}`}>
            <Icon of={Ellipsis} />
          </Button>
        )}
        items={props.menu}
      />
    </div>
  );
}

/** A card of rows with dividers. */
export const Rows = (props: { children: JSX.Element }) => (
  <div class="divide-y divide-separator rounded-lg bg-surface px-4">{props.children}</div>
);
