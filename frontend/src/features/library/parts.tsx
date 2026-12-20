import type { JSX } from "@solidjs/web";
import { Search, Upload } from "lucide";
import { createSignal, Show } from "solid-js";

import type { LibraryEntry } from "../../api/types.gen";
import { persisted } from "../../lib/persisted";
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
  defaults?: Record<string, string | number | boolean>;
  enabled?: boolean;
  family?: string;
  guidance?: string;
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

export const [files, showFiles] = persisted("library-files", { shown: false });
/** Files & Variants, an administrator's: Files, file actions, pool members, non-generation models and IDs. */
export function useFilesShown() {
  const me = useMe();
  return () => isAdmin(me) && files.shown;
}

/**
 * A section's sticky toolbar, one row on every device: search on the left, then the section's
 * controls in one order (Sort, Filters, views, tools, Import & Export) and its New (`action`) last.
 * On phones search is an icon that takes the whole row while open or filled. A section without a
 * list to search leaves out `onQ`.
 */
export function Toolbar(props: {
  q?: string;
  onQ?: (q: string) => void;
  noun: string;
  action?: JSX.Element;
  children?: JSX.Element;
}) {
  const [open, setOpen] = createSignal(false);
  const field = () => desktop() || open() || !!props.q;
  return (
    <div
      class={[
        "sticky top-0 z-(--layer-raised) -mx-(--page-inset) flex min-h-14 items-center gap-1 px-(--page-inset) py-1.5 md:gap-2",
        desktop() ? "bg-overlay" : "bg-background",
      ]}
    >
      <Show when={props.onQ}>
        {(onQ) => (
          <Show
            when={field()}
            fallback={
              <Button variant="ghost" label={`Search ${props.noun}`} onClick={() => setOpen(true)}>
                <Icon of={Search} />
              </Button>
            }
          >
            <TextField
              class="min-w-0 flex-1 md:max-w-80"
              label={`Search ${props.noun}`}
              hideLabel
              placeholder={`Search ${props.noun}`}
              icon={<Icon of={Search} />}
              inputmode="search"
              autofocus={!desktop()}
              value={props.q ?? ""}
              onChange={onQ()}
              onBlur={() => setOpen(false)}
            />
          </Show>
        )}
      </Show>
      <Show when={desktop() || !field() || !props.onQ}>
        <div class="ml-auto flex shrink-0 items-center gap-1 max-[359px]:gap-0 md:gap-2">
          {props.children}
          {props.action}
        </div>
      </Show>
    </div>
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
