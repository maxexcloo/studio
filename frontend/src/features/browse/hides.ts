import { api } from "../../api/client";
import type { PluginHidden } from "../../api/types.gen";
import { queryOptions } from "../../data/cache/options";
import { queryClient } from "../../queries/client";
import { useObserved } from "../../queries/observed";
import { toast } from "../../ui/toast";

/** Where something was hidden from. */
export type Source = "civitai" | "reddit";
/** What a hide names: its kind (an item, a creator, a model, a subreddit) and key. */
export type HideRef = { kind: string; key: string };

export const hidesKey = (source: Source) => ["plugin", source, "hides"];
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
  return {
    items,
    /** Whether any of these is hidden: an item, or its creator, model or place. */
    hides: (...refs: HideRef[]) => refs.some((r) => items().some((h) => same(h, r))),
  };
}
export type Hides = ReturnType<typeof useHides>;

/** Puts a hide's list in place at once, then as Studio answers. */
const settle = (source: Source, edit: (items: PluginHidden[]) => PluginHidden[]) => {
  const key = hidesKey(source);
  const before = queryClient.getQueryData<{ items: PluginHidden[] | null }>(key);
  queryClient.setQueryData(key, { items: edit(before?.items ?? []) });
  return (answer?: { items: PluginHidden[] | null }) =>
    void queryClient.setQueryData(key, answer ?? before);
};

/** Shows it again. */
export function unhide(source: Source, ref: HideRef) {
  const done = settle(source, (items) => items.filter((h) => !same(h, ref)));
  const params = { kind: ref.kind, key: ref.key };
  const request =
    source === "civitai"
      ? api.request("DELETE /api/plugins/civitai/hides/{kind}/{key}", { params })
      : api.request("DELETE /api/plugins/reddit/hides/{kind}/{key}", { params });
  void request.then(done, () => {
    done();
    toast.error("Couldn't show that again");
  });
}

/**
 * Keeps something out of the source's listings, at once, offering Undo; an item's prompt teaches
 * Taste. `name` and `thumbnail` show it in the Hidden list.
 */
export function hide(
  source: Source,
  ref: HideRef & { name: string; thumbnail?: string; prompt?: string },
) {
  const { kind, key } = ref;
  const body = { name: ref.name, thumbnail: ref.thumbnail, prompt: ref.prompt };
  const done = settle(source, (items) => [
    { kind, key, name: ref.name, thumbnail: ref.thumbnail, hiddenAt: Date.now() },
    ...items.filter((h) => !same(h, ref)),
  ]);
  const params = { kind, key };
  const request =
    source === "civitai"
      ? api.request("PUT /api/plugins/civitai/hides/{kind}/{key}", { params, body })
      : api.request("PUT /api/plugins/reddit/hides/{kind}/{key}", { params, body });
  void request.then(
    (answer) => {
      done(answer);
      toast.success(`Hid ${ref.name}`, {
        action: { label: "Undo", onClick: () => unhide(source, ref) },
      });
    },
    () => {
      done();
      toast.error("Couldn't hide that");
    },
  );
}
