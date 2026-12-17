import type { JSX } from "@solidjs/web";
import { Search, Upload } from "lucide";
import { createContext, createSignal, Show, useContext } from "solid-js";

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

/** Whether this account may change Library records: administrators only. */
export function useCanEdit() {
  const me = useMe();
  return (_kind: string) => isAdmin(me);
}

/** The current section's title, which desktop toolbars lead with. */
export const SectionTitle = createContext("");

/**
 * A section's sticky top, the same in every section. Desktop puts the title and the section's New
 * (`action`) on one row, then search and the section's controls on the next, in one order: Sort,
 * Filters, views, tools, Import & Export. Phones put them on one row under the header: search on
 * the left, the controls and New on the right. A section without a list to search leaves out `onQ`.
 */
export function Toolbar(props: {
  q?: string;
  onQ?: (q: string) => void;
  noun: string;
  action?: JSX.Element;
  children?: JSX.Element;
}) {
  const title = useContext(SectionTitle);
  const [open, setOpen] = createSignal(false);
  // On phones search is an icon that takes the whole row while open or filled.
  const field = () => desktop() || open() || !!props.q;
  const search = (onQ: (q: string) => void) => (
    <TextField
      class={desktop() ? "max-w-80 min-w-40 flex-1" : "min-w-0 flex-1"}
      label={`Search ${props.noun}`}
      hideLabel
      placeholder={`Search ${props.noun}`}
      icon={<Icon of={Search} />}
      inputmode="search"
      autofocus={!desktop()}
      value={props.q ?? ""}
      onChange={onQ}
      onBlur={() => setOpen(false)}
    />
  );
  return (
    <Show
      when={desktop()}
      fallback={
        <div class="sticky top-0 z-(--layer-raised) -mx-(--page-inset) flex min-h-14 items-center gap-1 bg-background px-(--page-inset) py-1.5">
          <Show when={props.onQ}>
            {(onQ) => (
              <Show
                when={field()}
                fallback={
                  <Button
                    variant="ghost"
                    label={`Search ${props.noun}`}
                    onClick={() => setOpen(true)}
                  >
                    <Icon of={Search} />
                  </Button>
                }
              >
                {search(onQ())}
              </Show>
            )}
          </Show>
          <Show when={!field() || !props.onQ}>
            <div class="ml-auto flex items-center gap-1">
              {props.children}
              {props.action}
            </div>
          </Show>
        </div>
      }
    >
      <div class="sticky top-0 z-(--layer-raised) -mx-(--page-inset) bg-overlay px-(--page-inset) pb-3">
        <div class="flex min-h-16 items-center gap-2">
          <h2 class="min-w-0 flex-1 truncate pl-4 text-lg font-medium">{title}</h2>
          {props.action}
        </div>
        <Show when={props.onQ || props.children}>
          <div class="flex items-center gap-2">
            <Show when={props.onQ}>{(onQ) => search(onQ())}</Show>
            <div class="ml-auto flex shrink-0 items-center gap-2">{props.children}</div>
          </div>
        </Show>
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

/** A field's visible label above a control that names itself only to assistive tech. */
export const Labelled = (props: { label: string; children: JSX.Element }) => (
  <div class="space-y-1.5">
    <p class="label">{props.label}</p>
    {props.children}
  </div>
);
