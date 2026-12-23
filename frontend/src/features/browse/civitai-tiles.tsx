import type { JSX } from "@solidjs/web";
import {
  Bookmark,
  Check,
  Download,
  Heart,
  ListPlus,
  Play,
  Text,
  ThumbsUp,
  WandSparkles,
} from "lucide";
import { createSignal, Show } from "solid-js";

import type { CivitaiItem, CivitaiModel } from "../../api/types.gen";
import { compact, duration } from "../../lib/format";
import { scaled } from "../../theme/presets";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { Icon } from "../../ui/icon";
import { Ring, Tick } from "../../ui/selection-bar";
import { CardLink } from "./card-link";
import { flush, reactions, typeName, view } from "./civitai-options";
import { InlineGallery } from "./inline-gallery";

const PILL =
  "flex items-center gap-1 rounded-full bg-scrim px-2 py-0.5 text-xs text-on-media tabular-nums";
/** The room under a model's picture for its name and, with details shown, its facts. */
export const modelFoot = () => scaled(view.facts ? 50 : 32);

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
        "size-full object-cover transition-[opacity,scale] duration-(--duration-base) ease-(--ease-out)",
        { "scale-[0.985] opacity-0": !loaded() },
        props.class,
      ]}
    />
  );
}

/** Marks a picture that lists the prompt it was made with. */
export const PromptMark = () => (
  <span
    class="grid size-6 place-items-center rounded-full bg-scrim text-on-media"
    title="Has Prompt"
  >
    <Icon of={Text} class="size-3.5" />
    <span class="sr-only">Has Prompt</span>
  </span>
);

type TileProps = {
  selecting: boolean;
  selected?: boolean;
  saved: boolean;
  /** Its page on Civitai, which a middle click opens. */
  href: string;
  onClick: (e: MouseEvent) => void;
  onSave: () => void;
  onLists: () => void;
};

/** A round control in a tile's corner: a mouse finds it by pointing at the tile, a finger always. */
const Corner = (props: {
  label: string;
  on?: boolean;
  of: typeof Bookmark;
  class?: string;
  onClick: () => void;
}) => (
  <button
    type="button"
    aria-label={props.label}
    aria-pressed={props.on === undefined ? undefined : props.on ? "true" : "false"}
    title={props.label}
    onClick={() => props.onClick()}
    class={[
      "grid size-9 cursor-pointer place-items-center outline-none pointer-coarse:size-11 [&>span]:focus-visible:ring-2 [&>span]:focus-visible:ring-focus",
      {
        "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100":
          !props.on,
      },
      props.class,
    ]}
  >
    <span
      class={[
        "grid size-7 place-items-center rounded-full",
        props.on ? "bg-accent text-accent-foreground" : "bg-scrim text-on-media",
      ]}
    >
      <Icon of={props.of} class={["size-4", { "fill-current": props.on }]} />
    </span>
  </button>
);

/**
 * A browser's tile, pressed, focused and selected as the gallery's: a tap opens it at once, or while
 * selecting toggles it, ticked top-left inside the accent ring.
 */
function Tile(props: {
  label?: string;
  href: string;
  selecting: boolean;
  selected?: boolean;
  onClick: (e: MouseEvent) => void;
  class?: string;
  children: JSX.Element;
}) {
  return (
    <CardLink
      href={props.href}
      label={props.label}
      selecting={props.selecting}
      selected={props.selected}
      onPress={(e) => props.onClick(e)}
      class={[
        "group relative w-full overflow-hidden bg-surface text-left transition duration-(--duration-fast) [@media(hover:hover)]:hover:bg-default",
        // Edge to edge, its focus ring sits inside it, over the picture.
        flush()
          ? "after:pointer-events-none after:absolute after:inset-0 after:ring-inset focus-visible:after:ring-2 focus-visible:after:ring-focus"
          : "focus-visible:ring-2 focus-visible:ring-focus md:rounded-tile",
        props.class,
      ].join(" ")}
    >
      {props.children}
      <Show when={props.selected}>
        <Ring flat={flush()} />
      </Show>
      <Show when={props.selecting}>
        <Tick on={props.selected} />
      </Show>
    </CardLink>
  );
}

/** A tile with Save top-right, and Save to List beside it for a mouse. */
function Savable(
  props: TileProps & { label: string; name: string; id: string; children: JSX.Element },
) {
  return (
    <div data-tile={props.id} class="group relative size-full">
      <Tile
        label={props.label}
        href={props.href}
        selecting={props.selecting}
        selected={props.selected}
        class="h-full"
        onClick={(e) => props.onClick(e)}
      >
        {props.children}
      </Tile>
      <Show when={!props.selecting}>
        <div class="absolute top-0 right-0 flex">
          <Corner
            label={`Save ${props.name} to List`}
            of={ListPlus}
            class="-mr-2 pointer-coarse:hidden"
            onClick={() => props.onLists()}
          />
          <Corner
            label={props.saved ? `Saved ${props.name}` : `Save ${props.name}`}
            on={!!props.saved}
            of={Bookmark}
            onClick={() => props.onSave()}
          />
        </div>
      </Show>
    </div>
  );
}

const badges = "pointer-events-none absolute flex items-center gap-1";

export function ModelTile(
  props: TileProps & {
    model: CivitaiModel;
    /** What this Studio has of it: Installed, In Library or how far its install is. */
    have?: string;
  },
) {
  const version = () => props.model.modelVersions?.[0];
  const cover = () => version()?.images?.[0];
  return (
    <Savable
      {...props}
      id={`model:${props.model.id}`}
      label={props.model.name}
      name={props.model.name}
    >
      <span class="flex size-full flex-col">
        <span class="relative block min-h-0 w-full flex-1 overflow-hidden bg-default">
          <Thumb src={cover()?.thumbnail} />
          <Show when={view.badges}>
            <Show when={props.have && !props.selecting}>
              <span class={`${badges} ${PILL} top-(--tile-inset) left-(--tile-inset)`}>
                {props.have}
                <Show when={!props.have!.startsWith("Installing")}>
                  <Icon of={Check} class="size-3" />
                </Show>
              </span>
            </Show>
            <span class={`${badges} bottom-(--tile-inset) left-(--tile-inset)`}>
              <span class={PILL}>{typeName(props.model.type)}</span>
              <Show when={cover()?.hasPositivePrompt}>
                <PromptMark />
              </Show>
            </span>
          </Show>
        </span>
        <span class="block w-full shrink-0 px-2 py-1.5" style={{ height: `${modelFoot()}px` }}>
          <span class="block truncate text-sm font-medium">{props.model.name}</span>
          <Show when={view.facts}>
            <span class="flex items-center justify-between gap-2 text-xs text-muted tabular-nums">
              <span class="min-w-0 truncate">
                {/* An upscaler's base is its type again. */}
                {version()?.baseModel !== props.model.type ? version()?.baseModel : ""}
              </span>
              <span class="flex shrink-0 items-center gap-2">
                <span class="flex items-center gap-0.5">
                  <Icon of={Download} class="size-3" />
                  {compact(props.model.stats?.downloadCount ?? 0)}
                </span>
                <span class="hidden items-center gap-0.5 md:flex">
                  <Icon of={ThumbsUp} class="size-3" />
                  {compact(props.model.stats?.thumbsUpCount ?? 0)}
                </span>
              </span>
            </span>
          </Show>
        </span>
      </span>
    </Savable>
  );
}

export const mediaName = (item: CivitaiItem) =>
  `${item.kind === "video" ? "Video" : "Image"} by ${item.username}`;

export function MediaTile(props: TileProps & { item: CivitaiItem }) {
  return (
    <Savable
      {...props}
      id={`media:${props.item.id}`}
      label={mediaName(props.item)}
      name={mediaName(props.item)}
    >
      <span class="relative block size-full overflow-hidden bg-default">
        <Thumb src={props.item.thumbnail} />
        <Show when={!props.selecting}>
          <span class={`${badges} top-(--tile-inset) left-(--tile-inset)`}>
            <Show when={props.item.kind === "video"}>
              <span
                class={
                  props.item.duration
                    ? PILL
                    : "grid size-6 place-items-center rounded-full bg-scrim text-on-media"
                }
              >
                <Icon of={Play} class="size-3" />
                {props.item.duration ? duration(props.item.duration) : ""}
              </span>
            </Show>
            <Show when={view.badges && props.item.mediaId}>
              <span class={PILL}>
                Imported
                <Icon of={Check} class="size-3" />
              </span>
            </Show>
          </span>
        </Show>
        <span class={`${badges} inset-x-(--tile-inset) bottom-(--tile-inset) justify-between`}>
          <Show when={view.facts} fallback={<span />}>
            <span class={PILL}>
              <Icon of={Heart} class="size-3" />
              {compact(reactions(props.item.stats))}
            </span>
          </Show>
          <span class="flex items-center gap-1">
            <Show when={view.badges && props.item.generation?.tool === "ComfyUI"}>
              <span class={PILL} title="Has ComfyUI Metadata">
                Comfy
              </span>
            </Show>
            <Show when={view.badges && props.item.generation?.prompt}>
              <PromptMark />
            </Show>
          </span>
        </span>
      </span>
    </Savable>
  );
}

const ratio = (of: { width: number; height: number } | undefined) =>
  Math.min(2, Math.max(0.75, (of && of.width / of.height) || 1));
const FEED = { head: 60, prompt: 56, foot: 48 };
/** A feed card's height for its width: its picture between its heading, prompt and actions. */
export const feedHeight = (e: { model: CivitaiModel } | { item: CivitaiItem }, width: number) =>
  "model" in e
    ? scaled(FEED.head + FEED.foot) + width / ratio(e.model.modelVersions?.[0]?.images?.[0])
    : scaled(FEED.head + FEED.foot + (e.item.generation?.prompt ? FEED.prompt : 0)) +
      width / ratio(e.item);
/** A picture near a feed's width, where Civitai's address says which size it gives. */
const wider = (url: string) => url.replace("/original=true/", "/width=1200/");

/** An image or video's thumbnail, whole, and a still's larger picture over it once loaded. */
export const Sample = (props: { thumbnail?: string; url?: string; still: boolean }) => (
  <>
    <Thumb src={props.thumbnail} class="object-contain!" />
    <Show when={props.still && props.url}>
      <img
        src={wider(props.url!)}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        class="absolute inset-0 size-full object-contain"
      />
    </Show>
  </>
);

/** A model, image or video as a card in one column, its actions in reach under its picture. */
export function FeedCard(
  props: TileProps & {
    of: { model: CivitaiModel } | { item: CivitaiItem };
    have?: string;
    /** Installs a LoRA this Studio can, at one press. */
    onInstall?: () => void;
    busy: boolean;
    onImport: () => void;
    onPrompt: () => void;
  },
) {
  const model = () => ("model" in props.of ? props.of.model : undefined);
  const item = () => ("item" in props.of ? props.of.item : undefined);
  const tileKey = () => (model() ? `model:${model()!.id}` : `media:${item()!.id}`);
  const label = () => model()?.name ?? mediaName(item()!);
  const about = () =>
    (model()
      ? [
          typeName(model()!.type),
          model()!.modelVersions?.[0]?.baseModel,
          model()!.creator?.username && `by ${model()!.creator!.username}`,
        ]
      : [item()!.baseModel]
    )
      .filter(Boolean)
      .join(" · ");
  const prompt = () => item()?.generation?.prompt;
  // A model shows its version's samples; an image or video, itself.
  const pictures = () =>
    model()
      ? (model()!.modelVersions?.[0]?.images ?? []).map((i) => ({
          kind: i.type === "video" ? ("video" as const) : ("image" as const),
          url: i.url,
          thumbnail: i.thumbnail,
        }))
      : [
          {
            kind: item()!.kind === "video" ? ("video" as const) : ("image" as const),
            url: item()!.url,
            thumbnail: item()!.thumbnail,
          },
        ];
  const slides = () =>
    pictures().map((p, i) => ({
      ...p,
      key: `${tileKey()}:${i}`,
      video: p.kind === "video" ? { file: p.url, poster: p.thumbnail } : undefined,
    }));
  return (
    <article
      data-tile={tileKey()}
      class="relative flex size-full flex-col overflow-hidden bg-surface md:rounded-lg"
    >
      <div
        class="flex shrink-0 items-center gap-3 px-4"
        style={{ height: `${scaled(FEED.head)}px` }}
      >
        {/* It covers the card, so a press on its name or prompt opens it as its picture does. */}
        <CardLink
          href={props.href}
          label={label()}
          selecting={props.selecting}
          selected={props.selected}
          stretch
          onPress={(e) => props.onClick(e)}
          class="min-w-0 flex-1 focus-visible:status-focused"
        >
          <h3 class="truncate text-base leading-5 font-medium">{label()}</h3>
          <p class="truncate text-xs text-muted">{about()}</p>
        </CardLink>
        <Show when={item()?.generation?.tool === "ComfyUI"}>
          <Chip title="Has ComfyUI Metadata">Comfy</Chip>
        </Show>
        <Show when={props.have}>
          <span class="flex shrink-0 items-center gap-1 text-xs text-muted tabular-nums">
            {props.have}
            <Show when={!props.have!.startsWith("Installing")}>
              <Icon of={Check} class="size-3.5" />
            </Show>
          </span>
        </Show>
        <Show when={props.selecting}>
          <Tick on={props.selected} inline />
        </Show>
      </div>
      <div
        class={["min-h-0 w-full flex-1 bg-default", { "relative z-2": !props.selecting }]}
        inert={props.selecting}
      >
        <InlineGallery slides={slides()} onOpen={(_, e) => props.onClick(e)}>
          {(i) => (
            <Sample
              thumbnail={pictures()[i()]?.thumbnail}
              url={pictures()[i()]?.url}
              still={pictures()[i()]?.kind === "image"}
            />
          )}
        </InlineGallery>
      </div>
      <Show when={prompt()}>
        <p
          class="shrink-0 overflow-hidden px-4 pt-2 text-sm text-muted"
          style={{ height: `${scaled(FEED.prompt)}px` }}
        >
          <span class="line-clamp-2">{prompt()}</span>
        </p>
      </Show>
      <div
        class={["flex shrink-0 items-center gap-1 pr-1 pl-4", { "relative z-2": !props.selecting }]}
        style={{ height: `${scaled(FEED.foot)}px` }}
      >
        <span class="flex items-center gap-3 text-sm text-muted tabular-nums">
          <Show when={model()}>
            <span class="flex items-center gap-1" title="Downloads">
              <Icon of={Download} />
              {compact(model()!.stats?.downloadCount ?? 0)}
            </span>
          </Show>
          <span class="flex items-center gap-1" title="Likes">
            <Icon of={model() ? ThumbsUp : Heart} />
            {compact(model() ? (model()!.stats?.thumbsUpCount ?? 0) : reactions(item()!.stats))}
          </span>
        </span>
        <span class="ml-auto" />
        <Show when={!props.selecting}>
          <Show when={prompt()}>
            <Button variant="ghost" label="Use Prompt" onClick={() => props.onPrompt()}>
              <Icon of={WandSparkles} />
            </Button>
          </Show>
          <Show when={item()}>
            <Button
              variant="ghost"
              label={item()!.mediaId ? "Imported" : "Import"}
              disabled={props.busy || !!item()!.mediaId}
              onClick={() => props.onImport()}
            >
              <Icon of={item()!.mediaId ? Check : Download} />
            </Button>
          </Show>
          <Show when={props.onInstall}>
            <Button variant="ghost" label="Install" onClick={() => props.onInstall!()}>
              <Icon of={Download} />
            </Button>
          </Show>
          <Button variant="ghost" label="Save to List" onClick={() => props.onLists()}>
            <Icon of={ListPlus} />
          </Button>
          <Button
            variant="ghost"
            label={props.saved ? "Saved" : "Save"}
            aria-pressed={props.saved ? "true" : "false"}
            onClick={() => props.onSave()}
          >
            <Icon of={Bookmark} class={{ "fill-current": props.saved }} />
          </Button>
        </Show>
      </div>
      <Show when={props.selected}>
        <Ring />
      </Show>
    </article>
  );
}
