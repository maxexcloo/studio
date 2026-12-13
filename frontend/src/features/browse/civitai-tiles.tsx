import { Check, Download, Heart, Play, Star } from "lucide";
import { Show } from "solid-js";

import type { CivitaiItem, CivitaiModel } from "../../api/types.gen";
import { Icon } from "../../ui/icon";

const compact = new Intl.NumberFormat("en-AU", { notation: "compact" }).format;
const tile =
  "group overflow-hidden rounded-md bg-surface text-left outline-none focus-visible:ring-2 focus-visible:ring-focus";

function Selected(props: { on?: boolean }) {
  return (
    <Show when={props.on}>
      <span class="absolute inset-0 flex items-start justify-start bg-accent/25 p-2 ring-2 ring-accent ring-inset">
        <span class="rounded-full bg-accent p-1 text-white">
          <Icon of={Check} class="size-3.5" />
        </span>
      </span>
    </Show>
  );
}

export function ModelTile(props: { model: CivitaiModel; marked?: boolean; onClick: () => void }) {
  return (
    <button type="button" class={tile} onClick={() => props.onClick()}>
      <div class="relative aspect-[4/5] overflow-hidden bg-default">
        <img
          src={props.model.modelVersions?.[0]?.images?.[0]?.thumbnail}
          alt=""
          loading="lazy"
          class="size-full object-cover transition-transform duration-(--duration-base) group-hover:scale-[1.03]"
        />
        <span class="absolute top-2 left-2 rounded-full bg-scrim px-2 py-0.5 text-xs text-white">
          {props.model.type === "LORA" ? "LoRA" : props.model.type}
        </span>
        <Show when={props.model.installed}>
          <span class="absolute top-2 right-2 rounded-full bg-scrim px-2 py-0.5 text-xs text-white">
            In Library
          </span>
        </Show>
        <Selected on={props.marked} />
      </div>
      <div class="p-2">
        <p class="truncate text-sm">{props.model.name}</p>
        <p class="flex items-center gap-2 text-xs text-muted tabular-nums">
          {props.model.modelVersions?.[0]?.baseModel}
          <span class="flex items-center gap-0.5">
            <Icon of={Download} class="size-3" />
            {compact(props.model.stats?.downloadCount ?? 0)}
          </span>
          <Show when={props.model.stats?.rating}>
            {(rating) => (
              <span class="flex items-center gap-0.5">
                <Icon of={Star} class="size-3" />
                {rating().toFixed(1)}
              </span>
            )}
          </Show>
        </p>
      </div>
    </button>
  );
}

export function MediaTile(props: { item: CivitaiItem; marked?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={`${props.item.kind === "video" ? "Video" : "Image"} by ${props.item.username}`}
      class={[tile, "relative mb-2 block w-full break-inside-avoid"]}
      onClick={() => props.onClick()}
    >
      <img
        src={props.item.thumbnail}
        alt=""
        loading="lazy"
        style={{ "aspect-ratio": `${props.item.width} / ${props.item.height}` }}
        class="w-full bg-default object-cover"
      />
      <Show when={props.item.kind === "video"}>
        <span class="absolute top-2 left-2 rounded-full bg-scrim p-1 text-white">
          <Icon of={Play} class="size-3" />
        </span>
      </Show>
      <span class="absolute bottom-2 left-2 flex items-center gap-1 rounded-full bg-scrim px-2 py-0.5 text-xs text-white tabular-nums">
        <Icon of={Heart} class="size-3" />
        {compact(props.item.stats?.likeCount ?? 0)}
      </span>
      <Selected on={props.marked} />
    </button>
  );
}
