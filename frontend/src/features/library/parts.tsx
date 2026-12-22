import { Upload } from "lucide";
import { Show } from "solid-js";

import type { LibraryEntry } from "../../api/types.gen";
import { shortDate } from "../../lib/format";
import { recordLine } from "../../lib/record-line";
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

/** What a LoRA row says of it: its description, else its trigger words. */
export const loraLine = (l: { description?: string; triggers?: string[] }) =>
  recordLine(l.description, l.triggers?.length ? `Trigger: ${l.triggers.join(", ")}` : "");

/** A saved record's version and last save, as its row ends: "v3 · Updated 6 Dec". */
export const savedLine = (e?: Pick<LibraryEntry, "savedAt" | "version">) =>
  e?.savedAt ? `v${e.version} · Updated ${shortDate(new Date(e.savedAt))}` : "";
