// An item's public share page, and what its own record adds for a share or a copy.
import { createSignal } from "solid-js";

import { api } from "../../../api/client";
import { queries } from "../../../data/cache/queries";
import { heldOrAsked, queryClient } from "../../../queries/client/client";

export const fetchDetail = (id: number) => queryClient.fetchQuery(queries.detail(id));

const [shareChanges, setShareChanges] = createSignal(0, { ownedWrite: true });

queryClient.getQueryCache().subscribe((event) => {
  if (event.query.queryKey[2] === "shares" && event.type !== "observerResultsUpdated")
    setShareChanges((n) => n + 1);
});

/** Whether the item has a public share page; false until known, and the first ask finds out. */
export const hasLinks = (id: number) => {
  shareChanges();
  return (heldOrAsked(queries.shares(id))?.data?.length ?? 0) > 0;
};

/** Creates the item's public share page, or returns the one it has. */
export const shareLink = async (id: number) => {
  const created = await api.request("POST /api/plugins/shares/media/{id}", {
    params: { id: String(id) },
  });
  queryClient.setQueryData(queries.shares(id).queryKey, (list) => [
    ...(list ?? []).filter((s) => s.id !== created.id),
    { createdAt: created.createdAt, id: created.id, url: created.url },
  ]);
  return created.url;
};

/** Revokes every public share page of the item. */
export const revokeShares = async (id: number) => {
  const shares = (await queryClient.fetchQuery(queries.shares(id))) ?? [];
  await Promise.all(
    shares.map((s) =>
      api.request("DELETE /api/plugins/shares/media/{id}/{share}", {
        params: { id: String(id), share: s.id },
      }),
    ),
  );
  queryClient.setQueryData(queries.shares(id).queryKey, []);
};
