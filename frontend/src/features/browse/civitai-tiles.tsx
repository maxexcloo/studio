import type { JSX } from "@solidjs/web";
import { Bookmark, Check, Download, Ellipsis, Heart, Play, ThumbsUp, WandSparkles } from "lucide";
import { createSignal, Show } from "solid-js";

import type { CivitaiItem, CivitaiModel } from "../../api/types.gen";
import { compact, duration } from "../../lib/format";
import { desktop } from "../../lib/viewport";
import { scaled } from "../../theme/presets";
import { BarDivider } from "../../ui/action-bar";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { Ring, Tick } from "../../ui/selection-bar";
import { HoverClip, useHoverPlay, Poster } from "../../ui/tile-media";
import { PILL } from "../gallery/clip";
import { TileActions } from "../gallery/tile-actions";
import { CardLink } from "./card-link";
import { flush, reactions, typeName, view } from "./civitai-options";
import { InlineGallery } from "./inline-gallery";
import { Caption, ComfyMark, ImportedMark, PILLS, PromptMark, TileSave } from "./tile-save";

type TileProps = {
  selecting: boolean;
  selected?: boolean;
  saved: boolean;
  /** Its page on Civitai, which a middle click opens. */
  href: string;
  onClick: (e: MouseEvent) => void;
  onSave: () => void;
};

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

/**
 * A tile with its corners as the gallery's: pills top left, `⋯` top right on desktop and Save bottom
 * right, where Like sits, all over its picture.
 */
function Savable(
  props: TileProps & {
    label: string;
    id: string;
    /** A video's play on hover. */
    clip?: ReturnType<typeof useHoverPlay>;
    children: JSX.Element;
  },
) {
  return (
    <div
      data-tile={props.id}
      class="group relative size-full"
      onPointerEnter={(e) => props.clip?.enter(e)}
      onPointerLeave={() => props.clip?.leave()}
    >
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
        <span class="pointer-events-none absolute inset-0 z-2 [&_button]:pointer-events-auto">
          <Show when={desktop()}>
            <TileActions />
          </Show>
          <TileSave saved={props.saved} onToggle={() => props.onSave()} />
        </span>
      </Show>
    </div>
  );
}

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
    <Savable {...props} id={`model:${props.model.id}`} label={props.model.name}>
      <span class="relative block size-full overflow-hidden bg-default">
        <Poster src={cover()?.thumbnail} />
        <Show when={view.badges && !props.selecting}>
          <span class={PILLS}>
            <Show when={cover()?.hasPositivePrompt}>
              <PromptMark />
            </Show>
            <Show when={props.have}>
              <span class={PILL}>
                {props.have}
                <Show when={!props.have!.startsWith("Installing")}>
                  <Icon of={Check} />
                </Show>
              </span>
            </Show>
          </span>
        </Show>
        <Caption
          pinned={view.captions}
          title={props.model.name}
          side={view.badges && typeName(props.model.type)}
          detail={
            <>
              {/* An upscaler's base is its type again. */}
              <span class="min-w-0 truncate">
                {version()?.baseModel !== props.model.type ? version()?.baseModel : ""}
              </span>
              <span class="flex shrink-0 items-center gap-0.5">
                <Icon of={Download} />
                {compact(props.model.stats?.downloadCount ?? 0)}
              </span>
              <span class="flex shrink-0 items-center gap-0.5">
                <Icon of={ThumbsUp} />
                {compact(props.model.stats?.thumbsUpCount ?? 0)}
              </span>
            </>
          }
        />
      </span>
    </Savable>
  );
}

/** The model that made an item, by the name Civitai gives it, else its base model. */
const madeWith = (item: CivitaiItem) =>
  item.generation?.resources?.find((r) => /^(checkpoint|model)$/i.test(r.type ?? ""))?.name ||
  item.generation?.model ||
  item.baseModel;

export const mediaName = (item: CivitaiItem) =>
  `${item.kind === "video" ? "Video" : "Image"} by ${item.username}`;

export function MediaTile(props: TileProps & { item: CivitaiItem }) {
  const clip = useHoverPlay(() => props.item.kind === "video");
  return (
    <Savable {...props} id={`media:${props.item.id}`} label={mediaName(props.item)} clip={clip}>
      <span class="relative block size-full overflow-hidden bg-default">
        <Poster src={props.item.thumbnail} />
        {/* Civitai's small transcode, as a tile needs no more. */}
        <HoverClip
          src={props.item.url.replace("/original=true/", "/transcode=true,width=450/")}
          playing={clip.playing()}
        />
        <Show when={!props.selecting}>
          <span class={PILLS}>
            <Show when={props.item.kind === "video"}>
              <span class={PILL} role="img" aria-label="Video" title="Video">
                <Icon of={Play} />
                {props.item.duration ? duration(props.item.duration) : ""}
              </span>
            </Show>
            <Show when={view.badges}>
              <Show when={props.item.generation?.tool === "ComfyUI"}>
                <ComfyMark />
              </Show>
              <Show
                when={props.item.generation?.prompt && props.item.generation.tool !== "ComfyUI"}
              >
                <PromptMark />
              </Show>
              <Show when={props.item.mediaId}>
                <ImportedMark />
              </Show>
            </Show>
          </span>
        </Show>
        <Caption
          pinned={view.captions}
          title={mediaName(props.item)}
          detail={
            <>
              <span class="min-w-0 truncate">{madeWith(props.item)}</span>
              <span class="flex shrink-0 items-center gap-0.5">
                <Icon of={Heart} />
                {compact(reactions(props.item.stats))}
              </span>
            </>
          }
        />
      </span>
    </Savable>
  );
}

const ratio = (of: { width: number; height: number } | undefined) =>
  Math.min(2, Math.max(0.75, (of && of.width / of.height) || 1));
const FEED = { head: 52, foot: 48 };
/**
 * A feed card's prompt is as tall as its text: one line where it is short enough to fit any card's
 * width, else two. Its height is known before it shows, as the feed places cards by their heights.
 */
const promptLines = (prompt: string) => (prompt.length > 40 ? 2 : 1);
const promptHeight = (prompt?: string) => (prompt ? 8 + 20 * promptLines(prompt) : 0);
/** A feed card's height for its width: its picture between its heading, prompt and actions. */
export const feedHeight = (e: { model: CivitaiModel } | { item: CivitaiItem }, width: number) =>
  "model" in e
    ? scaled(FEED.head + FEED.foot) + width / ratio(e.model.modelVersions?.[0]?.images?.[0])
    : scaled(FEED.head + FEED.foot + promptHeight(e.item.generation?.prompt)) +
      width / ratio(e.item);
/** A picture near a feed's width, where Civitai's address says which size it gives. */
const wider = (url: string) => url.replace("/original=true/", "/width=1200/");

/** An image or video's thumbnail, whole, and a still's larger picture over it once loaded. */
export const Sample = (props: { thumbnail?: string; url?: string; still: boolean }) => (
  <>
    <Poster src={props.thumbnail} class="object-contain!" />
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
    /** What ⋯ offers: the tile menu's rows, without Select. */
    menu: () => MenuItem[];
    onImport: () => Promise<unknown>;
    onPrompt: () => void;
  },
) {
  const model = () => ("model" in props.of ? props.of.model : undefined);
  const item = () => ("item" in props.of ? props.of.item : undefined);
  // This card's own import, as Reddit's cards show theirs.
  const [importing, setImporting] = createSignal(false);
  const tileKey = () => (model() ? `model:${model()!.id}` : `media:${item()!.id}`);
  const label = () => model()?.name ?? mediaName(item()!);
  const about = () =>
    (model()
      ? [
          typeName(model()!.type),
          model()!.modelVersions?.[0]?.baseModel,
          model()!.creator?.username && `by ${model()!.creator!.username}`,
        ]
      : [madeWith(item()!), !!item()!.duration && duration(item()!.duration!)]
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
      ahead: [p.thumbnail, p.kind === "image" ? wider(p.url) : undefined],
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
          style={{ height: `${scaled(promptHeight(prompt()))}px` }}
        >
          <span class={promptLines(prompt()!) > 1 ? "line-clamp-2" : "line-clamp-1"}>
            {prompt()}
          </span>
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
          <Show when={item()}>
            <Button
              variant="ghost"
              label={item()!.mediaId ? "Imported" : "Import"}
              disabled={props.busy || !!item()!.mediaId}
              onClick={() => {
                setImporting(true);
                void props.onImport().finally(() => setImporting(false));
              }}
            >
              <Show when={!importing()} fallback={<Spinner />}>
                <Icon of={item()!.mediaId ? Check : Download} />
              </Show>
            </Button>
          </Show>
          <Show when={props.onInstall}>
            <Button variant="ghost" label="Install" onClick={() => props.onInstall!()}>
              <Icon of={Download} />
            </Button>
          </Show>
          <Show when={prompt()}>
            <Button variant="ghost" label="Use Prompt" onClick={() => props.onPrompt()}>
              <Icon of={WandSparkles} />
            </Button>
          </Show>
          <Show when={prompt() || item() || props.onInstall}>
            <BarDivider />
          </Show>
          <Button
            variant="ghost"
            label={props.saved ? "Saved" : "Save"}
            aria-pressed={props.saved ? "true" : "false"}
            data-mark
            onClick={() => props.onSave()}
          >
            <Icon of={Bookmark} class={{ "fill-star text-star": props.saved }} />
          </Button>
          <Menu
            label={label()}
            items={props.menu()}
            trigger={(p) => (
              <Button {...p} variant="ghost" label="More">
                <Icon of={Ellipsis} />
              </Button>
            )}
          />
        </Show>
      </div>
      <Show when={props.selected}>
        <Ring />
      </Show>
    </article>
  );
}
