import type { JSX } from "@solidjs/web";
import { Play } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { mediaLabel, thumbUrl, warmedPlaceholderOf } from "../../api/media";
import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { duration } from "../../lib/format";
import { usePreviews } from "../../queries/jobs";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Page } from "../../ui/page";
import { CORNER, HoverClip } from "../gallery/clip";
import type { Step } from "./steps";

const status = (step: Step) => {
  if (step.job?.status === "failed") return "Failed";
  if (step.job?.status === "cancelled") return "Stopped";
  const made = step.items.length;
  return step.waiting ? `${made} of ${made + step.waiting}` : "";
};

/**
 * One step: its prompt as the heading with any `children` at its end, the change that wrote it and
 * its progress beneath, then its results, and a tile for each still to come.
 */
export function StepView(props: { step: Step; children?: JSX.Element }) {
  const making = () => props.step.waiting > 0;
  const [open, setOpen] = createSignal(false);
  return (
    <section
      aria-label={props.step.prompt}
      class="pb-4"
      // Steps out of view skip layout and paint, so a long trail scrolls as lightly as a short one.
      style={{ "content-visibility": "auto", "contain-intrinsic-size": "auto 32rem" }}
    >
      <Page class="space-y-1 pb-2">
        <div class="flex min-h-10 items-start gap-2">
          <h2 class="flex max-w-full min-w-0 items-center gap-2 rounded-md bg-surface px-3 py-1.5 text-sm font-medium">
            <Show when={making()}>
              <Spinner />
            </Show>
            {/* A long prompt shows two lines; a tap shows the rest. */}
            {/* oxlint-disable-next-line studio/no-raw-control -- the heading's own text is the control */}
            <button
              type="button"
              aria-expanded={open() ? "true" : "false"}
              class={["min-w-0 text-left", { "line-clamp-2": !open() }]}
              onClick={() => setOpen(!open())}
            >
              {props.step.prompt}
            </button>
          </h2>
          <span class="flex-1" />
          {props.children}
        </div>
        <Show when={props.step.change || status(props.step)}>
          <p class="flex gap-2 px-3 text-xs text-muted">
            <span class="min-w-0 flex-1 truncate">{props.step.change}</span>
            <span
              class={[
                "shrink-0 tabular-nums",
                { "text-danger": props.step.job?.status === "failed" },
              ]}
            >
              {status(props.step)}
            </span>
          </p>
        </Show>
      </Page>
      <div class="grid grid-cols-2 gap-1 px-1 md:grid-cols-4 md:gap-1.5 md:px-(--page-inset)">
        <For each={props.step.items} keyed={(m) => m.id}>
          {(m) => <Made item={m()} aspect={props.step.aspect} />}
        </For>
        <For each={Array.from({ length: props.step.waiting }, (_, i) => i)} keyed={false}>
          {(i) => (
            <Waiting
              job={props.step.job}
              index={props.step.items.length + i()}
              aspect={props.step.aspect}
            />
          )}
        </For>
      </div>
    </section>
  );
}

/**
 * A result: its thumbnail over its ThumbHash, fading in once loaded; a clip shows its length and, like
 * the gallery's, plays on hover with a mouse, and a picture has a play button that animates it. The
 * page's handlers open it, its menu or Animate.
 */
function Made(props: { item: StoreMedia; aspect: string }) {
  const [loaded, setLoaded] = createSignal(false);
  const [hover, setHover] = createSignal(false);
  return (
    <div
      onPointerEnter={(e) => setHover(props.item.kind === "video" && e.pointerType === "mouse")}
      onPointerLeave={() => setHover(false)}
      data-id={props.item.id}
      role="button"
      tabindex="0"
      // A clip shares its picture's title, so its name says which is which.
      aria-label={
        props.item.kind === "video" && props.item.title
          ? `${props.item.title} (Video)`
          : mediaLabel(props.item)
      }
      class="relative cursor-pointer overflow-hidden rounded-tile outline-none focus-visible:ring-2 focus-visible:ring-focus"
      style={{ "aspect-ratio": props.aspect, background: warmedPlaceholderOf(props.item) }}
    >
      <img
        src={thumbUrl(props.item)}
        alt=""
        decoding="async"
        draggable="false"
        onLoad={() => setLoaded(true)}
        class={[
          "size-full object-cover transition-opacity duration-(--duration-fast) select-none",
          loaded() ? (props.item.verdict === "hide" ? "opacity-40" : "") : "opacity-0",
        ]}
      />
      <HoverClip item={props.item} playing={hover()} />
      <Show when={props.item.kind === "video"}>
        <span class={CORNER}>{duration(props.item.duration)}</span>
      </Show>
      <Show when={props.item.kind === "image"}>
        <Button
          data-animate
          variant="tertiary"
          size="sm"
          label="Animate"
          class="absolute bottom-(--tile-inset) left-(--tile-inset) rounded-full bg-scrim text-on-media"
        >
          <Icon of={Play} />
        </Button>
      </Show>
    </div>
  );
}

/** A result still to come: Radiance's live preview, soft, until the result replaces it. */
function Waiting(props: { job?: StoreJob; index: number; aspect: string }) {
  const previews = usePreviews(() => props.job?.id ?? 0);
  return (
    <div
      aria-label="Generating"
      class="relative overflow-hidden rounded-tile bg-surface"
      style={{ "aspect-ratio": props.aspect }}
    >
      <Show when={previews()[props.index]}>
        {(src) => <img src={src()} alt="" class="size-full scale-110 object-cover blur-md" />}
      </Show>
    </div>
  );
}
