import { api } from "../../api/client";
import { listFilter } from "./filters";
import { setSelecting, setSelection } from "./selection-state";
import { type Kind } from "./state";

/** Selects every match of the current filters, loaded or not. */
export async function selectAll(kind: Kind) {
  const found = await api.request("GET /api/media", {
    query: { ...listFilter(kind), ids: "true" },
  });
  setSelecting(kind, true);
  setSelection(kind, found.ids ?? []);
}
