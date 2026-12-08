import { ActionIcon, Button, Group, Text } from "@mantine/core";
import { useState } from "react";

import { iconSizes } from "../../theme";
import { icons } from "../../ui/icons";
import { failure } from "../../ui/notify";
import { SelectAll } from "../../ui/SelectAll";

/**
 * An embedded browser's selected items, which end with the listing they were chosen in; Import
 * saves each with `importItem`.
 */
export function useBrowserSelection<Item extends { id: number | string }>(
  results: string,
  items: Item[],
  importItem: (item: Item) => Promise<unknown>,
) {
  type Id = Item["id"];
  const [selection, setSelection] = useState<{ listing: string; ids: Set<Id> }>();
  const [importing, setImporting] = useState(false);
  const selected = selection?.listing === results ? selection.ids : undefined;
  const set = (ids: Set<Id> | undefined) => setSelection(ids && { listing: results, ids });
  const toggle = (id: Id) => {
    const ids = new Set(selected);
    if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    set(ids);
  };
  /** Saves each selected item to the account's Uploads, keeping selected those that failed. */
  const importSelected = async () => {
    if (!selected?.size || importing) return;
    setImporting(true);
    const chosen = items.filter(({ id }) => selected.has(id));
    const results = await Promise.allSettled(chosen.map((item) => importItem(item)));
    const failed = new Set(
      chosen.filter((_, index) => results[index]!.status === "rejected").map(({ id }) => id),
    );
    if (failed.size) failure(`Couldn't import ${failed.size} of ${chosen.length} selected items.`);
    set(failed.size ? failed : undefined);
    setImporting(false);
  };
  return {
    selected,
    importing,
    toggle,
    importSelected,
    start: () => set(new Set()),
    end: () => set(undefined),
    set,
  };
}

/** The selection bar: Exit, Select All over the loaded items, the count and Import. */
export function BrowserSelection<Item extends { id: number | string }>({
  label,
  selection,
  items,
}: {
  /** The bar's accessible name, such as Civitai Selection. */
  label: string;
  selection: ReturnType<typeof useBrowserSelection<Item>>;
  items: Item[];
}) {
  const { selected = new Set<Item["id"]>(), importing } = selection;
  const allSelected = items.length > 0 && items.every(({ id }) => selected.has(id));
  const selectAll = () => {
    const ids = new Set(selected);
    for (const { id } of items) {
      if (allSelected) ids.delete(id);
      else ids.add(id);
    }
    selection.set(ids);
  };
  return (
    <Group gap="3xs" wrap="nowrap" aria-label={label}>
      <ActionIcon
        aria-label="Exit Selection"
        variant="subtle"
        color="gray"
        disabled={importing}
        onClick={selection.end}
      >
        <icons.clear size={iconSizes.lg} />
      </ActionIcon>
      <SelectAll
        selected={allSelected || (items.some(({ id }) => selected.has(id)) && "mixed")}
        disabled={importing || !items.length}
        onClick={selectAll}
      />
      <Text size="xs" fw={500} role="status" style={{ whiteSpace: "nowrap" }}>
        {selected.size} Selected
      </Text>
      <Button
        size="compact-sm"
        disabled={importing || !selected.size}
        onClick={() => void selection.importSelected()}
      >
        Import
      </Button>
    </Group>
  );
}
