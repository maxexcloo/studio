import { useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { Trophy } from "lucide";
import { For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { CompareComparison, StoreMedia } from "../../api/types.gen";
import { ago, count } from "../../lib/format";
import { Icon } from "../../ui/icon";

export const comparisonGrid =
  "grid grid-cols-2 gap-3 md:grid-cols-[repeat(auto-fill,minmax(14rem,1fr))]";

/** A comparison's results, its winner first. */
export const comparisonMedia = (c: CompareComparison): StoreMedia[] =>
  [...(c.variants ?? [])]
    .sort(
      (a, b) =>
        Number(b.media?.some((m) => m.id === c.winnerId)) -
        Number(a.media?.some((m) => m.id === c.winnerId)),
    )
    .flatMap((v) => v.media ?? []);

/** A comparison's card in a grid: up to three results, its title and how it stands; opens `href`. */
export function ComparisonCard(props: { c: CompareComparison; href: string; menu?: JSX.Element }) {
  const navigate = useNavigate();
  return (
    <div class="group relative space-y-2">
      {/* A whole card is the target, which no src/ui control shapes. */}
      {/* oxlint-disable-next-line studio/no-raw-control */}
      <button
        type="button"
        onClick={() => navigate(props.href)}
        class="block w-full space-y-2 text-left"
      >
        <div class="grid aspect-4/3 grid-flow-col gap-0.5 overflow-hidden rounded-md bg-default">
          <For each={comparisonMedia(props.c).slice(0, 3)}>
            {(m) => <img src={thumbUrl(m)} alt="" loading="lazy" class="size-full object-cover" />}
          </For>
        </div>
        <div class="px-0.5 pr-8">
          <p class="flex items-center gap-1.5 truncate text-sm font-medium group-hover:underline">
            <Show when={props.c.winnerId}>
              <Icon of={Trophy} class="size-3.5 shrink-0 text-muted" />
            </Show>
            {props.c.title || props.c.prompt}
          </p>
          <p class="truncate text-xs text-muted">
            {count(props.c.variants?.length ?? 0, "Variant")} ·{" "}
            {props.c.status === "running" || props.c.status === "queued"
              ? "Running"
              : props.c.status === "failed"
                ? "Failed"
                : ago(props.c.createdAt)}
          </p>
        </div>
      </button>
      <Show when={props.menu}>
        <div class="absolute right-0 bottom-0">{props.menu}</div>
      </Show>
    </div>
  );
}
