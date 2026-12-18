import { api } from "../../api/client";
import { filterOf } from "./filters";
import { setSelecting, setSelection } from "./selection-state";
import { choices, transient, type Kind } from "./state";

/** Selects every match of the current filters, loaded or not. */
export async function selectAll(kind: Kind) {
  const found = await api.request("GET /api/media", {
    query: { ...filterOf(kind, choices(kind), transient(kind)), ids: "true" },
  });
  setSelecting(kind, true);
  setSelection(kind, found.ids ?? []);
}
