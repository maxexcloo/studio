// The grid's columns on this device, and whether it heads each day.
import { choices, type Choices, choose, type Scope } from "../../../app/gallery/gallery-state";
import { columnsOn, withColumns } from "../../../lib/screen/columns";

/** The grid's columns on this device; a feed has one. Discards shows in a dialog. */
export const columnsOf = (kind: Scope) => {
  const c = choices(kind);
  return c.layout === "feed" ? 1 : columnsOn(c.columns, kind === "discards");
};

/** Whether the grid heads each day, as it does sorted by date. */
export const byDay = (c: Choices) => c.sort === "newest" || c.sort === "oldest";

/** Sets the grid's columns on this device, within its range. */
export const setColumns = (kind: Scope, n: number) =>
  choose(kind, { columns: withColumns(choices(kind).columns, n) });
