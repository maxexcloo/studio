import { compareNames } from "./compareNames";

/** The text a table's query matches; every word of the query must appear. */
export type SearchText<T> = (row: T) => (string | number | undefined | null | false)[];

export function filterTableRows<T>(rows: T[], query: string, searchText?: SearchText<T>) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return terms.length && searchText
    ? rows.filter((row) => {
        const text = searchText(row).filter(Boolean).join(" ").toLowerCase();
        return terms.every((term) => text.includes(term));
      })
    : rows;
}

/** Column values in order: numbers by value, text by name, missing values last. */
export function compare(a: string | number | undefined, b: string | number | undefined) {
  if (a === undefined || a === "") return b === undefined || b === "" ? 0 : 1;
  if (b === undefined || b === "") return -1;
  return typeof a === "number" && typeof b === "number" ? a - b : compareNames(`${a}`, `${b}`);
}
