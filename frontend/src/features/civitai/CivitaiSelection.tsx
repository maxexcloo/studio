import { ActionIcon, Button, Group, Text } from "@mantine/core";
import { useState } from "react";
import { api } from "studio-web";
import type { CivitaiItem } from "studio-web/civitai";

import { icons } from "../../ui/icons";
import { failure } from "../../ui/notify";
import { SelectAll } from "../../ui/SelectAll";

/** The listing's selected items, which end with the listing they were chosen in. */
export function useCivitaiSelection(results: string, items: CivitaiItem[]) {
  const [selection, setSelection] = useState<{ listing: string; ids: Set<number> }>();
  const [importing, setImporting] = useState(false);
  const selected = selection?.listing === results ? selection.ids : undefined;
  const set = (ids: Set<number> | undefined) => setSelection(ids && { listing: results, ids });
  const toggle = (id: number) => {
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
    const results = await Promise.allSettled(
      chosen.map(({ url }) => api.request("POST /api/media/import/url", { body: { url } })),
    );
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
export function CivitaiSelection({
  selection,
  items,
}: {
  selection: ReturnType<typeof useCivitaiSelection>;
  items: CivitaiItem[];
}) {
  const { selected = new Set<number>(), importing } = selection;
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
    <Group gap={2} wrap="nowrap" aria-label="Civitai Selection">
      <ActionIcon
        aria-label="Exit Selection"
        variant="subtle"
        color="gray"
        disabled={importing}
        onClick={selection.end}
      >
        <icons.clear size={18} />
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
