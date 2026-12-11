import { api } from "../../api/client";

import { setSelecting, setSelection } from "./selection-state";
import { choices, filterOf, transient, type Kind } from "./state";

/** Selects every match of the current filters, loaded or not, plus any given extras. */
export async function selectAll(kind: Kind, extra: number[] = []) {
  const found = await api.request("GET /api/media", {
    query: { ...filterOf(kind, choices(kind), transient(kind)), ids: "true" },
  });
  setSelecting(kind, true);
  setSelection(kind, [...(found.ids ?? []), ...extra]);
}
