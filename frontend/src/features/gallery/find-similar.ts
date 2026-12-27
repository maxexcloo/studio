import { useNavigate } from "@solidjs/router";

import { api } from "../../api/client";
import type { StoreMedia } from "../../api/types.gen";
import { toast } from "../../ui/toast";
import { openNarrowed, showSimilar, type Kind } from "./state";

/** Similar: opens the gallery on what looks most like the items taken together, then runs `done`. */
export function useFindSimilar() {
  const navigate = useNavigate();
  return (kind: Kind, items: StoreMedia[], title: string, done?: () => void) => {
    const ids = items.map((m) => m.id);
    // Asked first, so a gallery without an embedding model says so instead of failing to list.
    void api
      .request("GET /api/media", { query: { kind, similar: ids.map(String), limit: "1" } })
      .then(
        () => {
          done?.();
          openNarrowed(navigate, kind, () => showSimilar(kind, ids, title));
        },
        (e) => toast.error(e instanceof Error ? e.message : "Couldn't find similar items."),
      );
  };
}
