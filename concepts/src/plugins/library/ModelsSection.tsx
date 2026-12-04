import { useState } from "react";

import { Stack, Table, type TableColumn } from "@/kit";

type Model = { id: string; kind: string; name: string; size: string };

const MODELS: Model[] = [
  { id: "aurora", kind: "Image", name: "Aurora XL", size: "6.9 GB" },
  { id: "drift", kind: "Video", name: "Drift Motion", size: "11.2 GB" },
  { id: "ember", kind: "LoRA", name: "Ember Film Grain", size: "144 MB" },
  { id: "tide", kind: "Upscaler", name: "Tide 4×", size: "64 MB" },
];

const COLUMNS: TableColumn<Model>[] = [
  { id: "name", isRowHeader: true, label: "Name" },
  { id: "kind", label: "Kind" },
  { align: "end", id: "size", label: "Size" },
];

/** Placeholder settings section: sample models, sortable. */
export default function LibrarySettings() {
  const [sort, setSort] = useState<{ column: keyof Model; direction: "ascending" | "descending" }>({
    column: "name",
    direction: "ascending",
  });
  const rows = MODELS.toSorted((a, b) => {
    const order = a[sort.column].localeCompare(b[sort.column]);
    return sort.direction === "ascending" ? order : -order;
  });
  return (
    <Stack gap={2}>
      <Table
        columns={COLUMNS}
        label="Models"
        onSortChange={(next) =>
          setSort({ column: next.column as keyof Model, direction: next.direction })
        }
        rows={rows}
        sortDescriptor={sort}
      />
    </Stack>
  );
}
