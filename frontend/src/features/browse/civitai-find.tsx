import { createMemo, For, Show } from "solid-js";

import type { CivitaiItem } from "../../api/types.gen";
import { useCivitaiModels } from "../../queries/browse";
import { Chip } from "../../ui/chips";
import { isMedia, showOnly, view } from "./civitai-options";

/** Whether an image or video's prompt, creator, base model or tags hold every word of a search. */
export function matches(item: CivitaiItem, q: string) {
  if (!q) return true;
  const text = [
    item.generation?.prompt,
    item.username,
    item.baseModel,
    ...(item.tags ?? []).map((t) => t.name),
  ]
    .join(" ")
    .toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

/**
 * A search of images or videos. Civitai can't search their prompts, so this says how many were read
 * and offers what it can list in full: those made with a matching model, with a tag or by a creator.
 */
export function MediaSearch(props: { read: CivitaiItem[]; found: number }) {
  const models = useCivitaiModels(
    () => ({ q: view.q, sort: "Most Downloaded", period: "AllTime" }),
    () => isMedia() && view.q.length > 1,
  );
  const named = () => (models.data?.pages?.[0]?.items ?? []).slice(0, 4);
  // Civitai lists by a tag's ID, which only the items carrying the tag give.
  const tags = createMemo(() => {
    const term = view.q.toLowerCase();
    const seen = new Map<number, { id: number; name: string; uses: number }>();
    for (const item of props.read)
      for (const tag of item.tags ?? []) {
        if (!tag.name.toLowerCase().includes(term)) continue;
        const had = seen.get(tag.id);
        seen.set(tag.id, { ...tag, uses: (had?.uses ?? 0) + 1 });
      }
    return [...seen.values()].sort((a, b) => b.uses - a.uses).slice(0, 4);
  });
  return (
    <div class="flex flex-wrap items-center gap-2 px-(--media-text-inset) pb-2 text-sm">
      <p role="status" class="mr-1 text-muted tabular-nums">
        {props.found.toLocaleString("en-AU")} of the {props.read.length.toLocaleString("en-AU")}{" "}
        {view.tab} read so far
      </p>
      <For each={tags()} keyed={(t) => t.id}>
        {(t) => (
          <Chip onClick={() => showOnly({ mediaTag: { id: t().id, name: t().name } })}>
            {`Tagged ${t().name}`}
          </Chip>
        )}
      </For>
      <For each={named()} keyed={(m) => m.id}>
        {(m) => (
          <Chip onClick={() => showOnly({ model: { id: m().id, name: m().name } })}>
            <span class="max-w-56 truncate">{`Made With ${m().name}`}</span>
          </Chip>
        )}
      </For>
      <Show when={!/\s/.test(view.q)}>
        <Chip onClick={() => showOnly({ creator: view.q })}>{`By ${view.q}`}</Chip>
      </Show>
    </div>
  );
}
