import type { JSX } from "@solidjs/web";
import { Check, Download, Heart, Play, Star } from "lucide";
import { createSignal, Show } from "solid-js";

import type { CivitaiItem, CivitaiModel } from "../../api/types.gen";
import { Icon } from "../../ui/icon";
import { typeName } from "./civitai-options";

const compact = new Intl.NumberFormat("en-AU", { notation: "compact" }).format;
const pill = "absolute rounded-full bg-scrim px-2 py-0.5 text-xs text-on-media tabular-nums";

/**
 * A browser's tile, pressed, focused and selected as the gallery's: a tap opens it at once, or while
 * selecting toggles it, ticked top-left inside the accent ring.
 */
export function Tile(props: {
  label?: string;
  selecting: boolean;
  selected?: boolean;
  onClick: () => void;
  class?: string;
  children: JSX.Element;
}) {
  return (
    <button
      type="button"
      aria-label={props.label}
      aria-pressed={props.selecting ? (props.selected ? "true" : "false") : undefined}
      onClick={() => props.onClick()}
      class={[
        "group relative block w-full cursor-pointer overflow-hidden rounded-tile bg-surface text-left outline-none transition duration-(--duration-fast) active:scale-98 focus-visible:ring-2 focus-visible:ring-focus [@media(hover:hover)]:hover:bg-default",
        props.class,
      ]}
    >
      {props.children}
      <Show when={props.selecting}>
        <span
          class={`absolute top-(--tile-inset) left-(--tile-inset) grid size-6 place-items-center rounded-full border-2 ${
            props.selected
              ? "tick border-on-media bg-accent text-accent-foreground"
              : "border-on-media/80 bg-veil"
          }`}
        >
          <Show when={props.selected}>
            <Icon of={Check} class="size-3.5" />
          </Show>
        </span>
      </Show>
      <Show when={props.selected}>
        <span class="pointer-events-none absolute inset-0 rounded-tile ring-3 ring-accent ring-inset" />
      </Show>
    </button>
  );
}

/** A thumbnail fading in once loaded, over the placeholder that already holds its space. */
export function Thumb(props: { src?: string; class?: string }) {
  const [loaded, setLoaded] = createSignal(false);
  return (
    <img
      src={props.src}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      onLoad={() => setLoaded(true)}
      class={[
        "size-full object-cover transition-opacity duration-(--duration-fast)",
        { "opacity-0": !loaded() },
        props.class,
      ]}
    />
  );
}

export function ModelTile(props: {
  model: CivitaiModel;
  selecting: boolean;
  selected?: boolean;
  onClick: () => void;
}) {
  const version = () => props.model.modelVersions?.[0];
  return (
    <Tile selecting={props.selecting} selected={props.selected} onClick={() => props.onClick()}>
      <div class="relative aspect-4/5 overflow-hidden bg-default">
        <Thumb src={version()?.images?.[0]?.thumbnail} />
        <Show when={props.model.imported}>
          <span class={`${pill} top-(--tile-inset) right-(--tile-inset)`}>In Library</span>
        </Show>
      </div>
      <div class="p-2">
        <p class="truncate text-sm font-medium">{props.model.name}</p>
        <p class="flex items-center gap-2 truncate text-xs text-muted tabular-nums">
          {typeName(props.model.type)}
          {/* An upscaler's base is its type again. */}
          <Show when={version()?.baseModel !== props.model.type && version()?.baseModel}>
            <span class="truncate">{version()!.baseModel}</span>
          </Show>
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
    </Tile>
  );
}

export function MediaTile(props: {
  item: CivitaiItem;
  selecting: boolean;
  selected?: boolean;
  onClick: () => void;
}) {
  return (
    <Tile
      label={`${props.item.kind === "video" ? "Video" : "Image"} by ${props.item.username}`}
      selecting={props.selecting}
      selected={props.selected}
      class="mb-2 break-inside-avoid"
      onClick={() => props.onClick()}
    >
      <div
        class="bg-default"
        style={{ "aspect-ratio": `${props.item.width || 1} / ${props.item.height || 1}` }}
      >
        <Thumb src={props.item.thumbnail} />
      </div>
      <Show when={props.item.kind === "video"}>
        <span class="absolute top-(--tile-inset) right-(--tile-inset) rounded-full bg-scrim p-1 text-on-media">
          <Icon of={Play} class="size-3" />
        </span>
      </Show>
      <span class={`${pill} bottom-(--tile-inset) left-(--tile-inset) flex items-center gap-1`}>
        <Icon of={Heart} class="size-3" />
        {compact(props.item.stats?.likeCount ?? 0)}
      </span>
    </Tile>
  );
}
