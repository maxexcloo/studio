import { createMemo } from "solid-js";

import { api } from "../../api/client";
import type { PluginHidden } from "../../api/types.gen";
import { queryOptions } from "../../data/cache/options";
import { count } from "../../lib/values/format";
import { queryClient } from "../../queries/client/client";
import { useObserved } from "../../queries/client/observed";
import { toast } from "../../ui/notices/toast";

/** Where something was hidden from. */
export type Source = "civitai" | "reddit";
/** What a hide names: its kind (an item, a creator, a model, a subreddit) and key. */
export type HideRef = { kind: string; key: string };

const hidesKey = (source: Source) => ["plugin", source, "hides"];
const hidesQuery = (source: Source) =>
  queryOptions({
    queryFn: () =>
      source === "civitai"
        ? api.request("GET /api/plugins/civitai/hides")
        : api.request("GET /api/plugins/reddit/hides"),
    queryKey: hidesKey(source),
  });

const same = (a: HideRef, b: HideRef) =>
  a.kind === b.kind && a.key.toLowerCase() === b.key.toLowerCase();

/** What the account hid from a source, newest first, and whether any of some refs is hidden. */
export function useHides(source: Source) {
  const hides = useObserved(() => ({ ...hidesQuery(source), select: (r) => r.items ?? [] }));
  const items = (): PluginHidden[] => hides.data ?? [];
  const index = createMemo(() => new Set(items().map((h) => `${h.kind}:${h.key.toLowerCase()}`)));
  return {
    items,
    /** Whether any of these is hidden: an item, or its creator, model or place. */
    hides: (...refs: HideRef[]) => {
      const set = index();
      return refs.some((r) => set.has(`${r.kind}:${r.key.toLowerCase()}`));
    },
  };
}
export type Hides = ReturnType<typeof useHides>;

/** What Hidden lists something by, and the prompt that teaches Taste. */
type Hide = HideRef & { name: string; thumbnail?: string; prompt?: string };
type Answer = { items: PluginHidden[] | null };

/** Shows a change to the list at once, then as Studio answers. */
async function settle(
  source: Source,
  edit: (items: PluginHidden[]) => PluginHidden[],
  requests: Promise<Answer>[],
) {
  const queryKey = hidesKey(source);
  const before = queryClient.getQueryData<Answer>(queryKey);
  queryClient.setQueryData(queryKey, { items: edit(before?.items ?? []) });
  // Several answer in any order, so the list is read again once they all have.
  const many = requests.length > 1;
  try {
    const answers = await Promise.allSettled(requests);
    const failed = answers.find((a) => a.status === "rejected");
    if (failed) throw failed.reason;
    if (!many) queryClient.setQueryData(queryKey, await requests[0]);
  } catch (e) {
    queryClient.setQueryData(queryKey, before);
    throw e;
  } finally {
    if (many) void queryClient.invalidateQueries({ queryKey });
  }
}

/** Shows them again. */
export function unhide(source: Source, ...refs: HideRef[]) {
  void settle(
    source,
    (items) => items.filter((h) => !refs.some((r) => same(h, r))),
    refs.map(({ kind, key }) => {
      const params = { kind, key };
      return source === "civitai"
        ? api.request("DELETE /api/plugins/civitai/hides/{kind}/{key}", { params })
        : api.request("DELETE /api/plugins/reddit/hides/{kind}/{key}", { params });
    }),
  ).catch(() => void toast.error("Couldn't show that again."));
}

function applyHide(source: Source, hidden: Hide[]) {
  return settle(
    source,
    (items) => [
      ...hidden.map(({ kind, key, name, thumbnail }) => ({
        kind,
        key,
        name,
        thumbnail,
        hiddenAt: Date.now(),
      })),
      ...items.filter((h) => !hidden.some((r) => same(h, r))),
    ],
    hidden.map(({ kind, key, name, thumbnail, prompt }) => {
      const params = { kind, key };
      const body = { name, thumbnail, prompt };
      return source === "civitai"
        ? api.request("PUT /api/plugins/civitai/hides/{kind}/{key}", { params, body })
        : api.request("PUT /api/plugins/reddit/hides/{kind}/{key}", { params, body });
    }),
  );
}

/** Keeps things out of the source's listings, at once, offering Undo. */
export function hide(source: Source, ...hidden: Hide[]) {
  void applyHide(source, hidden).then(
    () =>
      toast.success(`Hid ${hidden.length === 1 ? hidden[0]!.name : count(hidden.length, "item")}`, {
        action: { label: "Undo", onClick: () => unhide(source, ...hidden) },
      }),
    () => void toast.error("Couldn't hide that."),
  );
}

/** Keeps things out of the source's listings quietly, for Review decks that keep Undo in their bar. */
export function hideQuiet(source: Source, ...hidden: Hide[]) {
  return applyHide(source, hidden).catch(() => void toast.error("Couldn't hide that."));
}
