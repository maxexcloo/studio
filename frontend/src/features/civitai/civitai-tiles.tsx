import type { JSX } from "@solidjs/web";
import { Check, CircleCheck, CircleSlash, Download, Play, ThumbsUp, WandSparkles } from "lucide";
import { createSignal, Show } from "solid-js";

import type { CivitaiItem, CivitaiModel } from "../../api/types.gen";
import { compact, duration } from "../../lib/format";
import { scaled } from "../../theme/presets";
import { BarDivider } from "../../ui/action-bar";
import { Button } from "../../ui/button";
import { DISLIKE, Icon, LIKE } from "../../ui/icon";
import { Menu, type MenuItem, MoreButton } from "../../ui/menu";
import { Ring, Tick } from "../../ui/selection-bar";
import { ICON_PILL, PILL, TileFoot, TileHead, TileMore } from "../../ui/tile-corners";
import { HoverClip, useHoverPlay, Poster } from "../../ui/tile-media";
import { CardLink } from "../browse/card-link";
import { InlineGallery } from "../browse/inline-gallery";
import { BrowseThumbs, ImportedMark, PromptMark } from "../browse/tile-thumbs";
import { flush, reactions, shown, shownUrl, typeName } from "./civitai-options";

type TileProps = {
  selecting: boolean;
  selected?: boolean;
  saved: boolean;
  /** Its page on Civitai, which a middle click opens. */
  href: string;
  onClick: (e: MouseEvent) => void;
  /** Like saves it; Dislike hides it. */
  onLike: () => void;
  onDislike: () => void;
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
          ? "after:pointer-events-none after:absolute after:inset-0 after:ring-inset focus-visible:after:status-focused-field"
          : "focus-visible:status-focused-field md:rounded-tile",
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
 * A tile in the one tile layout (`ui/tile-corners.tsx`): badges top left, `⋯` top right, the
 * caption bottom left and Like bottom right, where the gallery's sits, as the View menu's Show
 * says.
 */
function Savable(
  props: TileProps & {
    label: string;
    id: string;
    /** A video's play on hover. */
    clip?: ReturnType<typeof useHoverPlay>;
    badges: JSX.Element;
    caption: Pick<Parameters<typeof TileFoot>[0], "title" | "side" | "detail" | "end">;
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
      <span class="pointer-events-none absolute inset-0 z-2 overflow-hidden md:rounded-tile">
        <Show when={!props.selecting}>
          <TileHead
            shown={shown().badges}
            badges={props.badges}
            actions={shown().actions}
            more={<TileMore />}
          />
        </Show>
        <TileFoot
          caption={shown().captions}
          {...props.caption}
          buttons={
            <Show when={!props.selecting}>
              <BrowseThumbs
                saved={props.saved}
                actions={shown().actions}
                onLike={() => props.onLike()}
                onDislike={() => props.onDislike()}
              />
            </Show>
          }
        />
      </span>
    </div>
  );
}

/** Civitai's small transcode of a video, as a tile needs no more. */
const small = (url: string) => url.replace("/original=true/", "/transcode=true,width=450/");

export function ModelTile(
  props: TileProps & {
    model: CivitaiModel;
    /** What this Studio has of it: Installed, In Library or how far its install is. */
    have?: string;
    /** Whether it runs on a model Studio has. */
    works?: string;
  },
) {
  const version = () => props.model.modelVersions?.[0];
  const cover = () => version()?.images?.[0];
  const clip = useHoverPlay(() => cover()?.type === "video");
  return (
    <Savable
      {...props}
      clip={clip}
      id={`model:${props.model.id}`}
      label={props.model.name}
      badges={
        <>
          <span class={PILL} title="Downloads">
            <Icon of={Download} />
            {compact(props.model.stats?.downloadCount ?? 0)}
          </span>
          <span class={PILL} title="Likes">
            <Icon of={ThumbsUp} />
            {compact(props.model.stats?.thumbsUpCount ?? 0)}
          </span>
          <Show when={!props.have && props.works}>
            {(works) => (
              <span class={ICON_PILL} role="img" aria-label={works()} title={works()}>
                <Icon of={works() === "Works Here" ? CircleCheck : CircleSlash} />
              </span>
            )}
          </Show>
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
        </>
      }
      caption={{
        title: props.model.name,
        side: <span class="opacity-80">{typeName(props.model.type)}</span>,
        // An upscaler's base is its type again.
        detail: [
          version()?.baseModel !== props.model.type && version()?.baseModel,
          props.model.creator?.username && `by ${props.model.creator.username}`,
        ]
          .filter(Boolean)
          .join(" · "),
      }}
    >
      <span class="relative block size-full overflow-hidden bg-default">
        <Poster src={cover()?.thumbnail} />
        <HoverClip src={small(cover()?.url ?? "")} playing={clip.playing()} />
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
    <Savable
      {...props}
      id={`media:${props.item.id}`}
      label={mediaName(props.item)}
      clip={clip}
      badges={
        <>
          <Show when={props.item.kind === "video"}>
            <span class={PILL} role="img" aria-label="Video" title="Video">
              <Icon of={Play} />
              {props.item.duration ? duration(props.item.duration) : ""}
            </span>
          </Show>
          <span class={PILL} title="Likes">
            <Icon of={ThumbsUp} />
            {compact(reactions(props.item.stats))}
          </span>
          <Show when={props.item.generation?.prompt}>
            <PromptMark />
          </Show>
          <Show when={props.item.mediaId}>
            <ImportedMark />
          </Show>
        </>
      }
      caption={{
        title: mediaName(props.item),
        detail: madeWith(props.item),
      }}
    >
      <span class="relative block size-full overflow-hidden bg-default">
        <Poster src={props.item.thumbnail} />
        <HoverClip src={small(props.item.url)} playing={clip.playing()} />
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
const wider = (url: string) => url.replace("/original=true/", "/width=1200,optimized=true/");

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
        onError={(e) => (e.currentTarget.hidden = true)}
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
    works?: string;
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
          width: i.width,
          thumbnail: i.thumbnail,
        }))
      : [
          {
            kind: item()!.kind === "video" ? ("video" as const) : ("image" as const),
            url: item()!.url,
            width: item()!.width,
            thumbnail: item()!.thumbnail,
          },
        ];
  const slides = () =>
    pictures().map((p, i) => ({
      ...p,
      key: `${tileKey()}:${i}`,
      video: p.kind === "video" ? { file: shownUrl(p, true), poster: p.thumbnail } : undefined,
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
        <Show when={props.have}>
          <span class="flex shrink-0 items-center gap-1 text-xs text-muted tabular-nums">
            {props.have}
            <Show when={!props.have!.startsWith("Installing")}>
              <Icon of={Check} class="size-3.5" />
            </Show>
          </span>
        </Show>
        <Show when={!props.have && props.works}>
          <span class="shrink-0 text-xs text-muted">{props.works}</span>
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
          <span
            class={
              promptLines(prompt()!) > 1
                ? "line-clamp-2 wrap-break-word"
                : "line-clamp-1 wrap-break-word"
            }
          >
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
            <Icon of={ThumbsUp} />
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
              pending={importing()}
              onClick={() => {
                setImporting(true);
                void props.onImport().finally(() => setImporting(false));
              }}
            >
              <Icon of={item()!.mediaId ? Check : Download} />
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
            label={props.saved ? "Undo Like" : "Like"}
            aria-pressed={props.saved ? "true" : "false"}
            data-mark
            onClick={() => props.onLike()}
          >
            <Icon of={LIKE} class={{ "fill-star text-star": props.saved }} />
          </Button>
          <Button variant="ghost" label="Dislike" onClick={() => props.onDislike()}>
            <Icon of={DISLIKE} />
          </Button>
          <Menu label={label()} items={props.menu} trigger={(p) => <MoreButton {...p} />} />
        </Show>
      </div>
      <Show when={props.selected}>
        <Ring />
      </Show>
    </article>
  );
}
