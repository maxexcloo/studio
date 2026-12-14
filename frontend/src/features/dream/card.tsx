import type { JSX } from "@solidjs/web";
import { Trophy } from "lucide";
import { For, Show } from "solid-js";

import { displayUrl, posterUrl } from "../../api/media";
import type { DreamCard, StoreMedia } from "../../api/types.gen";
import { modelName, type Model } from "../../queries/models";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { plainPrompt } from "./caption";
import { Clip } from "./clip";

const SOURCES: Record<string, string> = {
  animate: "Animates an image",
  change: "Changes a kept image",
  comparison: "Comparison",
  explore: "New ground",
  extend: "Continues a kept clip",
  love: "From a Like",
  project: "Project",
  remaster: "Remasters a kept clip",
  revisit: "Revisits a liked image",
  series: "Series from a liked image",
  steer: "More like this",
  taste: "Familiar ground",
};
export const sourceLabel = (card: DreamCard) => SOURCES[card.source] ?? "Dream";
export const modelOf = (card: DreamCard, models: Model[] | undefined) => {
  const id = card.jobs?.[0]?.model;
  return id && modelName(models, id);
};
/** The caption under a card's prompt: its model and why it is here. */
export const captionOf = (card: DreamCard, models: Model[] | undefined, project?: string) =>
  [modelOf(card, models), whyLine(card, project)].filter(Boolean).join(" · ");
/** Dream's own review of the card's results against its project brief: their mean score out of 10. */
export const aiScore = (card: DreamCard) => {
  const scores = (card.choices ?? []).flatMap((c) => c.aiScore ?? []);
  return scores.length ? (scores.reduce((a, b) => a + b) / scores.length).toFixed(1) : undefined;
};
/** The one-line Why: source, project and Dream's own score. */
export const whyLine = (card: DreamCard, project?: string) =>
  [sourceLabel(card), project, aiScore(card)].filter(Boolean).join(" · ");

/** One result of a comparison card: what sets it apart (its side's name and model) and the result. */
export type CardSide = { label: string; model?: string; media: StoreMedia };

type FaceProps = {
  prompt: string;
  /** Beside the prompt; the row opens Details. */
  caption: string;
  media?: StoreMedia;
  /** The top card: it plays and its chrome can hide. */
  front?: boolean;
  bare?: boolean;
  onImageTap?: (e: MouseEvent) => void;
  onWhy?: () => void;
  /** A comparison's results, side by side in place of the one result. */
  sides?: CardSide[];
  /** The side the bar's actions and Details follow. */
  selected?: number;
  onSelect?: (side: number) => void;
  onPick?: (side: number) => void;
  children?: JSX.Element;
};

/** A card: the prompt, plainly, and its caption on a line each above the result, which fits inside the rest. */
export function CardFace(props: FaceProps) {
  return (
    <div class="flex size-full flex-col gap-1">
      <button
        type="button"
        aria-label="Details"
        onClick={() => props.onWhy?.()}
        class={[
          "flex h-10 w-full shrink-0 flex-col justify-center rounded-sm text-left transition-opacity duration-(--duration-base) focus-visible:status-focused",
          { "pointer-events-none opacity-0": props.bare },
        ]}
      >
        <span class="w-full truncate text-sm">{plainPrompt(props.prompt)}</span>
        <span class="w-full truncate text-xs text-muted">{props.caption}</span>
      </button>
      <Show
        when={props.sides}
        fallback={
          <div class="relative min-h-0 flex-1 overflow-hidden rounded-lg bg-surface shadow-overlay">
            <Show when={props.media}>
              {(m) => (
                <div class="absolute inset-0" onClick={(e) => props.onImageTap?.(e)}>
                  <Show when={m().kind === "video" && props.front} fallback={<Still media={m()} />}>
                    <Clip media={m()} />
                  </Show>
                </div>
              )}
            </Show>
            {props.children}
          </div>
        }
      >
        {(sides) => <Sides {...props} sides={sides()} />}
      </Show>
    </div>
  );
}

/**
 * A comparison's results beside each other, or above each other in a portrait deck, each named
 * below with its Pick. A tap selects the side the bar's actions follow.
 */
function Sides(props: FaceProps & { sides: CardSide[] }) {
  return (
    <div class="flex min-h-0 flex-1 gap-3 [@container(orientation:portrait)]:flex-col">
      <For each={props.sides}>
        {(side, i) => (
          <section aria-label={side.label} class="flex min-h-0 min-w-0 flex-1 flex-col gap-1">
            <button
              type="button"
              aria-label={`Select ${side.label}`}
              aria-pressed={props.selected === i() ? "true" : "false"}
              onClick={() => props.onSelect?.(i())}
              class={[
                "relative min-h-0 flex-1 overflow-hidden rounded-lg bg-surface shadow-overlay focus-visible:status-focused",
                {
                  "ring-2 ring-foreground ring-offset-2 ring-offset-background":
                    props.front && props.selected === i(),
                },
              ]}
            >
              <span class="absolute inset-0">
                <Still media={side.media} />
              </span>
            </button>
            <div
              class={[
                "flex h-10 shrink-0 items-center gap-2 transition-opacity duration-(--duration-base)",
                { "pointer-events-none opacity-0": props.bare },
              ]}
            >
              <div class="min-w-0 flex-1">
                <p class="truncate text-sm">{side.label}</p>
                <Show when={side.model && side.model !== side.label}>
                  <p class="truncate text-xs text-muted">{side.model}</p>
                </Show>
              </div>
              <Button
                size="sm"
                variant="secondary"
                aria-label={`Pick ${side.label}`}
                onClick={() => props.onPick?.(i())}
              >
                <Icon of={Trophy} />
                Pick
              </Button>
            </div>
          </section>
        )}
      </For>
    </div>
  );
}

// Decoded once loaded, even behind the top card, so it shows at once when its turn comes.
const Still = (props: { media: StoreMedia }) => (
  <img
    onLoad={(e) => void e.currentTarget.decode().catch(() => {})}
    src={props.media.kind === "video" ? posterUrl(props.media) : displayUrl(props.media)}
    alt={props.media.title}
    draggable="false"
    decoding="async"
    class="size-full object-contain select-none"
  />
);
