import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { CompareComparison, StoreMedia } from "../../api/types.gen";
import { ago, count } from "../../lib/format";

export const comparisonGrid =
  "grid grid-cols-2 gap-3 md:grid-cols-[repeat(auto-fill,minmax(14rem,1fr))]";

/** A comparison's results. */
export const comparisonMedia = (c: CompareComparison): StoreMedia[] =>
  (c.variants ?? []).flatMap((v) => v.media ?? []);

/** A comparison's card in a grid: up to three results led by the winner, its title and how it stands; opens `href`. */
export function ComparisonCard(props: { c: CompareComparison; href: string; menu?: JSX.Element }) {
  return (
    <div class="group relative space-y-2">
      <a
        href={props.href}
        draggable="false"
        class="block w-full space-y-2 rounded-md text-left outline-none focus-visible:status-focused"
      >
        <div class="grid aspect-4/3 grid-flow-col gap-0.5 overflow-hidden rounded-md bg-default">
          <For
            each={comparisonMedia(props.c)
              .toSorted(
                (a, b) => Number(b.id === props.c.winnerId) - Number(a.id === props.c.winnerId),
              )
              .slice(0, 3)}
          >
            {(m) => <img src={thumbUrl(m)} alt="" loading="lazy" class="size-full object-cover" />}
          </For>
        </div>
        <div class="px-0.5 pr-8">
          <p class="flex items-center gap-1.5 truncate text-sm font-medium group-hover:underline">
            {props.c.title || props.c.prompt}
          </p>
          <p class="truncate text-xs text-muted">
            {count(props.c.variants?.length ?? 0, "Variant")} ·{" "}
            {props.c.status === "running" || props.c.status === "queued"
              ? "Running"
              : props.c.status === "failed"
                ? "Failed"
                : props.c.winnerId
                  ? "Winner Picked"
                  : ago(props.c.createdAt)}
          </p>
        </div>
      </a>
      <Show when={props.menu}>
        <div class="absolute right-0 bottom-0">{props.menu}</div>
      </Show>
    </div>
  );
}
