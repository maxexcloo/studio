import { Clapperboard, Pencil } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { mediaLabel, thumbUrl, warmedPlaceholderOf } from "../../api/media";
import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { duration } from "../../lib/format";
import { usePreviews } from "../../queries/jobs";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Page } from "../../ui/page";
import type { useItemActions } from "../gallery/actions";
import { CORNER, HoverClip } from "../gallery/clip";
import type { Step } from "./steps";

const status = (step: Step) => {
  if (step.job?.status === "failed") return "Failed";
  if (step.job?.status === "cancelled") return "Stopped";
  const made = step.items.length;
  return step.waiting ? `${made} of ${made + step.waiting}` : "";
};

type Actions = ReturnType<typeof useItemActions>;

/**
 * One step: the change that wrote it, then the prompt it ran as its heading with its progress, then
 * its results and a tile for each still to come.
 */
export function StepView(props: {
  step: Step;
  actions: Actions;
  onEdit: (prompt: string) => void;
}) {
  const [open, setOpen] = createSignal(false);
  return (
    <section
      aria-label={props.step.prompt}
      class="pt-2 pb-4"
      // Steps out of view skip layout and paint, so a long trail scrolls as lightly as a short one.
      style={{ "content-visibility": "auto", "contain-intrinsic-size": "auto 32rem" }}
    >
      <Page class="pb-2">
        <Show when={props.step.change}>
          <p class="truncate text-xs text-muted">{props.step.change}</p>
        </Show>
        <div class="flex items-start gap-2">
          <h2 class="min-w-0 flex-1 text-sm font-medium">
            {/* A long prompt shows two lines; a tap shows the rest. */}
            <button
              type="button"
              aria-expanded={open() ? "true" : "false"}
              class={["text-left", { "line-clamp-2": !open() }]}
              onClick={() => setOpen(!open())}
            >
              {props.step.prompt}
            </button>
          </h2>
          <Show when={status(props.step)}>
            <span
              class={[
                "mt-0.5 flex shrink-0 items-center gap-1.5 text-xs tabular-nums",
                props.step.job?.status === "failed" ? "text-danger" : "text-muted",
              ]}
            >
              <Show when={props.step.waiting > 0}>
                <Spinner />
              </Show>
              {status(props.step)}
            </span>
          </Show>
          {/* A step still being written has only the change typed, not yet a prompt. */}
          <Show when={props.step.prompt && (props.step.job || !props.step.waiting)}>
            <Button
              variant="ghost"
              size="sm"
              label="Edit Prompt"
              class="-my-2 -mr-2 shrink-0 md:-my-1.5"
              onClick={() => props.onEdit(props.step.prompt)}
            >
              <Icon of={Pencil} />
            </Button>
          </Show>
        </div>
      </Page>
      <div class="grid grid-cols-2 gap-1 px-(--media-inset) md:grid-cols-4 md:gap-1.5">
        <For each={props.step.items} keyed={(m) => m.id}>
          {(m) => <Made item={m()} aspect={props.step.aspect} actions={props.actions} />}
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
 * the gallery's, plays on hover with a mouse, and a picture has an Animate menu over it. The
 * page's handlers open it or its own menu.
 */
function Made(props: { item: StoreMedia; aspect: string; actions: Actions }) {
  const [loaded, setLoaded] = createSignal(false);
  const [hover, setHover] = createSignal(false);
  return (
    <div
      onPointerEnter={(e) => setHover(props.item.kind === "video" && e.pointerType === "mouse")}
      onPointerLeave={() => setHover(false)}
      data-id={props.item.id}
      class="relative overflow-hidden rounded-tile"
      style={{ "aspect-ratio": props.aspect, background: warmedPlaceholderOf(props.item) }}
    >
      <button
        type="button"
        // A clip shares its picture's title, so its name says which is which.
        aria-label={
          props.item.kind === "video" && props.item.title
            ? `${props.item.title} (Video)`
            : mediaLabel(props.item)
        }
        class="block size-full cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-focus"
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
      </button>
      <Show when={props.item.kind === "image"}>
        {/* Its suggestions are asked for only as it opens, as a trail shows many pictures at once. */}
        <span
          data-animate
          class="contents"
          onClick={() => props.actions.want("motion", props.item)}
        >
          <Menu
            label="Animate"
            placement="top-start"
            items={props.actions.menus.animate(props.item)}
            trigger={(p) => (
              <Button
                {...p}
                variant="tertiary"
                size="sm"
                label="Animate"
                class="absolute bottom-(--tile-inset) left-(--tile-inset) rounded-full bg-scrim text-on-media"
              >
                <Icon of={Clapperboard} />
              </Button>
            )}
          />
        </span>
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
