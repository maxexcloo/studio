import { api } from "../../api/client";
import { listFilter } from "./filters";
import { setEverything, setSelecting } from "./selection-state";
import { type Kind } from "./state";

/** Selects every match of the current filters, loaded or not. */
export async function selectAll(kind: Kind) {
  const query = listFilter(kind);
  const found = await api.request("GET /api/media", { query: { ...query, ids: "true" } });
  setSelecting(kind, true);
  setEverything(kind, api.url("GET /api/media", { query }).split("?")[1] ?? "", found.ids ?? []);
}
