import { useState } from "react";

import { compareNames } from "./compareNames";
import { FilterChoices } from "./FilterChoices";

type Choice = string | { value: string; label: string };
type Column<T> = (row: T) => Choice | Choice[] | undefined;

/** Derive useful choices from the current view, independently of search and other filters. */
export function useListFilters<T>(rows: T[], columns: Record<string, Column<T>>) {
  const [selected, setSelected] = useState<Record<string, string | null>>({});
  const activeChoices: { label: string; value: string; rows: Set<T> }[] = [];
  const filters = Object.entries(columns)
    .sort(([a], [b]) => compareNames(a, b))
    .flatMap(([label, read]) => {
      const choices = new Map<string, { value: string; label: string; rows: Set<T> }>();
      for (const row of rows) {
        const result = read(row);
        for (const choice of result === undefined
          ? []
          : Array.isArray(result)
            ? result
            : [result]) {
          const option = typeof choice === "string" ? { value: choice, label: choice } : choice;
          const entry = choices.get(option.value) ?? { ...option, rows: new Set<T>() };
          entry.rows.add(row);
          choices.set(option.value, entry);
        }
      }
      const data = [...choices.values()]
        .filter((choice) => choice.rows.size < rows.length)
        .sort((a, b) => compareNames(a.label, b.label));
      if (!data.length) return [];
      const active = data.find(({ value }) => value === selected[label]);
      if (active) activeChoices.push({ ...active, label });
      return (
        <FilterChoices
          key={label}
          label={label}
          data={data}
          value={active?.value ?? null}
          onChange={(value) => setSelected((previous) => ({ ...previous, [label]: value }))}
        />
      );
    });
  return {
    rows: rows.filter((row) => activeChoices.every((choice) => choice.rows.has(row))),
    values: Object.fromEntries<string | undefined>(
      activeChoices.map(({ label, value }) => [label, value]),
    ),
    toolbar: {
      filters: filters.length > 0 && filters,
      filterCount: activeChoices.length,
      onClearFilters: () => setSelected({}),
    },
  };
}
