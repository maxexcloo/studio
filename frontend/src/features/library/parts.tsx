import { Upload } from "lucide";
import { Show } from "solid-js";

import type { LibraryEntry } from "../../api/types.gen";
import { persisted } from "../../lib/persisted";
import { isAdmin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";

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
