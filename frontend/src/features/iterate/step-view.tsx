import { useNavigate } from "@solidjs/router";
import {
  Clapperboard,
  CornerLeftUp,
  Ellipsis,
  GitBranch,
  History,
  Pencil,
  Shuffle,
  Trash2,
} from "lucide";
import { createSignal, For, Show } from "solid-js";

import { displayUrl, mediaLabel, thumbUrl, warmedPlaceholderOf } from "../../api/media";
import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { modelWait } from "../../data/models/model-wait";
import { desktop } from "../../lib/screen/viewport";
import { duration } from "../../lib/values/format";
import { usePreviews } from "../../queries/jobs/jobs";
import { Button } from "../../ui/buttons/button";
import { ClampedText } from "../../ui/marks/clamped-text";
import { Spinner } from "../../ui/marks/empty";
import { Icon } from "../../ui/marks/icon";
import { LoadingSign, useLoading } from "../../ui/marks/loading-sign";
import { GeneratingPreview } from "../../ui/media/generating-preview";
import { PILL } from "../../ui/media/tile-corners";
import { HoverClip, useHoverPlay } from "../../ui/media/tile-media";
import { buttonLabel, Menu, type MenuItem } from "../../ui/menus/menu";
import { menuSection } from "../../ui/menus/menu-items";
import { Page } from "../../ui/pages/page";
import { writer } from "../composer/prompt/trail";
import type { useItemActions } from "../items/menus/actions";
import { ItemPromptHistory, JobPromptHistory } from "../viewer/details/prompt-history";
import type { Step } from "./join";

/** What a step's actions do, said the same in its menu and in the session's own. */
export const ABOUT = {
  fork: "Starts a new session from it.",
  rewrite: "Runs your rewritten prompt.",
  vary: "Several takes on one change.",
};

const CORNER = `absolute top-(--tile-inset) left-(--tile-inset) ${PILL}`;

const status = (step: Step) => {
  const made = step.items.length;
  if (step.writing && modelWait()) return modelWait();
  if (step.waiting.length) return `${made} of ${made + step.waiting.length}`;
  if (step.jobs.length && step.jobs.every((job) => job.status === "failed")) return "Failed";
  return step.jobs.some((job) => job.status === "cancelled") ? "Stopped" : "";
};

/** A varied step goes by its change, as no one prompt of its pictures' describes them all. */
const heading = (step: Step) => (step.varied ? step.change || "Variations" : step.prompt);

type Actions = ReturnType<typeof useItemActions>;

/**
 * One step: the change that wrote it, then the prompt it ran as its heading with its progress, then
 * its results and a tile for each still to come.
 */
export function StepView(props: {
  step: Step;
  /** Whether it has just been sent, so it settles in. */
  arrives: boolean;
  actions: Actions;
  onEdit: (prompt: string) => void;
  onVary: (prompt: string) => void;
  onBranch: (item: StoreMedia) => void;
  onDelete: () => void;
  /** The trail the picture a trail started from came from, which it opens. */
  source?: { name: string; href: string };
  /** A picture's viewer address. */
  href: (m: StoreMedia) => string;
}) {
  const navigate = useNavigate();
  const stepChange = () => (!props.step.varied ? props.step.change : undefined);
  const stepStatus = () => status(props.step);
  const aspect = () => (desktop() ? props.step.aspect : "1");
  // The picture a trail started from belongs to the gallery or the trail it came from, not this one.
  const seed = () => props.step.key.startsWith("from:");
  // A varied step's pictures each have their own prompt, which their menus edit, vary and branch from.
  const picture = () =>
    props.step.varied || seed() ? undefined : props.step.items.find((m) => m.kind === "image");
  // A varied step's pictures each took a path of their own, which their Details show.
  const [history, setHistory] = createSignal(false);
  const made = () => (props.step.varied ? undefined : props.step.items[0]);
  const failed = () => props.step.jobs.find((job) => job.status === "failed");
  const stepActions = (): MenuItem[] => {
    const promptActions = Boolean(props.step.prompt && !props.step.varied);
    return [
      ...menuSection([
        ...(picture()
          ? [
              {
                label: "Continue From Here",
                description: ABOUT.fork,
                icon: <Icon of={GitBranch} />,
                onSelect: () => props.onBranch(picture()!),
              },
            ]
          : []),
        ...(promptActions
          ? [
              {
                label: "Edit Prompt",
                description: ABOUT.rewrite,
                icon: <Icon of={Pencil} />,
                onSelect: () => props.onEdit(props.step.prompt),
              },
              ...(writer()
                ? [
                    {
                      label: "Vary",
                      description: ABOUT.vary,
                      icon: <Icon of={Shuffle} />,
                      onSelect: () => props.onVary(props.step.prompt),
                    },
                  ]
                : []),
            ]
          : []),
        ...(made() || failed()
          ? [
              {
                label: `${history() ? "Hide" : "Show"} Prompt History`,
                slot: "Show Prompt History",
                icon: <Icon of={History} />,
                onSelect: () => setHistory((on) => !on),
              },
            ]
          : []),
      ]),
      ...(seed()
        ? []
        : [
            {
              label: "Delete Step",
              icon: <Icon of={Trash2} />,
              danger: true,
              divider: promptActions || !!made() || !!failed() || !!picture(),
              onSelect: () => props.onDelete(),
            },
          ]),
    ];
  };
  return (
    <section
      aria-label={heading(props.step)}
      class={["pt-2 pb-4", { "animate-step-in": props.arrives }]}
      // Steps out of view skip layout and paint, so a long trail scrolls as lightly as a short one.
      style={{
        "content-visibility": "auto",
        "contain-intrinsic-size": "auto 32rem",
      }}
    >
      <Page class="pb-2">
        <Show when={stepChange() || stepStatus() || props.source}>
          <div class="mb-0.5 flex items-center gap-2 text-xs">
            <Show when={props.source}>
              {(source) => (
                <Button
                  variant="ghost"
                  size="sm"
                  class="-my-1.5 -ml-3 min-w-0"
                  tone="muted"
                  onClick={() => navigate(source().href, { scroll: false })}
                >
                  <Icon of={CornerLeftUp} />
                  <span class="truncate">From {source().name}</span>
                </Button>
              )}
            </Show>
            <Show when={stepChange()}>
              {(change) => <p class="min-w-0 flex-1 truncate text-muted">{change()}</p>}
            </Show>
            <Show when={stepStatus()}>
              {(text) => (
                <span
                  class={[
                    "flex shrink-0 items-center gap-1.5 tabular-nums",
                    text() === "Failed" ? "text-danger" : "text-muted",
                  ]}
                >
                  <Show when={props.step.waiting.length > 0}>
                    <Spinner />
                  </Show>
                  {text()}
                </span>
              )}
            </Show>
          </div>
        </Show>
        <div class="flex items-start gap-2">
          <h2 class="min-w-0 flex-1 text-sm font-medium">
            {/* A long prompt shows two lines; a tap grows it open to show the rest. */}
            <ClampedText text={heading(props.step)} smooth />
          </h2>
          {/* A step still being written has only the change typed, not yet a prompt or a job to stop. */}
          <Show
            when={
              (props.step.items.length || props.step.jobs.length) && (!seed() || props.step.prompt)
            }
          >
            <Menu
              label="More"
              items={stepActions()}
              lone={(item) => (
                <Button
                  variant="ghost"
                  size="sm"
                  label={buttonLabel(item.label)}
                  class="-my-2 -mr-2 shrink-0 md:-my-1.5"
                  tone={item.danger ? "danger" : undefined}
                  onClick={() => item.onSelect?.()}
                >
                  {item.icon}
                </Button>
              )}
              trigger={(p) => (
                <Button
                  {...p}
                  variant="ghost"
                  size="sm"
                  label="More"
                  class="-my-2 -mr-2 shrink-0 md:-my-1.5"
                >
                  <Icon of={Ellipsis} />
                </Button>
              )}
            />
          </Show>
        </div>
        <Show when={history()}>
          <div class="expand pt-1">
            <Show
              when={made()}
              fallback={
                <Show when={failed()}>{(job) => <JobPromptHistory job={job()} open />}</Show>
              }
            >
              {(m) => <ItemPromptHistory id={m().id} open />}
            </Show>
          </div>
        </Show>
      </Page>
      {/* A phone's results run edge to edge as a photo grid: even squares without gaps or corners. */}
      <div class="grid grid-cols-2 px-(--media-inset) md:grid-cols-4 md:gap-1.5">
        <For each={props.step.items} keyed={(m) => m.id}>
          {(m) => (
            <Made item={m()} aspect={aspect()} actions={props.actions} href={props.href(m())} />
          )}
        </For>
        <For each={props.step.waiting} keyed={false}>
          {(slot) => <Waiting job={slot().job} index={slot().index} aspect={aspect()} />}
        </For>
      </div>
    </section>
  );
}

/**
 * A result: its thumbnail over its ThumbHash, fading in once loaded; a clip shows its length and, like
 * the gallery's, plays on hover with a mouse, and a picture has an Animate menu bottom
 * right, where a tile's buttons sit. The page's handlers open it or its own menu.
 */
function Made(props: { item: StoreMedia; aspect: string; actions: Actions; href: string }) {
  const [loaded, setLoaded] = createSignal(false);
  const clip = useHoverPlay(() => props.item.kind === "video");
  const load = useLoading();
  return (
    <div
      onPointerEnter={clip.enter}
      onPointerLeave={clip.leave}
      data-id={props.item.id}
      class="group relative overflow-hidden md:rounded-tile"
      style={{
        "aspect-ratio": props.aspect,
        background: warmedPlaceholderOf(props.item),
      }}
    >
      <a
        href={props.href}
        draggable="false"
        // A clip shares its picture's title, so its name says which is which.
        aria-label={
          props.item.kind === "video" && props.item.title
            ? `${props.item.title} (Video)`
            : mediaLabel(props.item)
        }
        class="block size-full cursor-pointer outline-none focus-visible:status-focused-inset"
      >
        <img
          src={thumbUrl(props.item)}
          alt=""
          decoding="async"
          draggable="false"
          onLoad={() => {
            setLoaded(true);
            load.image.onLoad();
          }}
          onError={load.image.onError}
          class={[
            "size-full object-cover transition-[opacity,scale] duration-(--duration-base) ease-(--ease-out) select-none",
            loaded()
              ? "[@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-[1.015]"
              : "scale-[0.985] opacity-0",
            { "opacity-40": loaded() && props.item.verdict === "hide" },
          ]}
        />
        <HoverClip src={displayUrl(props.item)} playing={clip.playing()} />
        <Show when={props.item.kind === "video"}>
          <span class={CORNER}>{duration(props.item.duration)}</span>
        </Show>
      </a>
      <Show when={load.loading()}>
        <LoadingSign class="top-2 right-2" />
      </Show>
      <Show when={props.item.kind === "image"}>
        {/* Its suggestions are asked for only as it is approached or opens, as a trail shows many pictures at once. */}
        <span
          data-animate
          class="contents"
          onPointerOver={() => props.actions.want("motion", props.item)}
          onFocusIn={() => props.actions.want("motion", props.item)}
          onClick={() => props.actions.want("motion", props.item)}
        >
          <Menu
            label="Animate"
            placement="top-end"
            items={() => props.actions.menus.animate(props.item)}
            trigger={(p) => (
              <Button
                {...p}
                variant="tertiary"
                size="sm"
                label="Animate"
                class="absolute right-(--tile-inset) bottom-(--tile-inset) rounded-full text-on-media [--button-bg-hover:var(--color-scrim)] [--button-bg:var(--color-scrim)]"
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

/** A result still to come: a glow, then Radiance's live preview, soft, until the result replaces it. */
function Waiting(props: { job?: StoreJob; index: number; aspect: string }) {
  const previews = usePreviews(() => props.job?.id ?? 0);
  return (
    <div
      aria-label="Generating"
      class="relative overflow-hidden bg-surface md:rounded-tile"
      style={{ "aspect-ratio": props.aspect }}
    >
      <GeneratingPreview
        src={previews()[props.index]}
        progress={props.job?.status === "running" ? props.job.progress : undefined}
      />
    </div>
  );
}
