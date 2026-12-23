import { Check, Clapperboard, Maximize2, Pencil, RefreshCw, SkipForward, Undo2 } from "lucide";
import { createEffect, For, Show } from "solid-js";

import { SHORTCUTS } from "../../lib/shortcuts";
import { ActionBar, ActionButton, NamedAction } from "../../ui/action-bar";
import { ContextMenu } from "../../ui/context-menu";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { PREPARE_AFTER } from "../gallery/action-menus";
import type { DeckMenus } from "./menus";
import type { Fling } from "./release";
import { REASONS, type Reason } from "./verdict";

const NAMED = [
  ["Animate", "animate", Clapperboard],
  ["Edit", "edit", Pencil],
  ["Recreate", "recreate", RefreshCw],
] as const;
const MODES = { animate: "motion", edit: "edit", recreate: "recreate" } as const;

/**
 * A verdict's light, which a drag toward it shows on its button: in it, under the icon, or round
 * it. Only its opacity changes, so lighting it repaints nothing.
 */
const Light = (props: { to: Fling; class: string }) => (
  <span
    data-fling={props.to}
    aria-hidden="true"
    class={[
      "pointer-events-none absolute rounded-full opacity-0 will-change-transform transition-opacity duration-(--duration-fast)",
      props.class,
    ]}
  />
);

/** The verdicts are circles, larger than the quiet tools and set apart from them. */
const CIRCLE = "relative border";
const LIKED =
  "border-star/30 bg-star/15 text-star hover:bg-star/20! aria-pressed:border-star aria-pressed:bg-star/25 aria-pressed:ring-2 aria-pressed:ring-star/40";
const PASSED = "border-danger/30 bg-danger-soft text-danger-soft-foreground hover:bg-danger/20!";
/** Rounds the verdicts' buttons whole, through the radius their controls read. */
const ROUND = { "--field-radius": "9999px" };

/**
 * A deck's bar, one row at every width: the create menus and Upscale named on desktop and quiet icons on
 * phones, as in the viewer, then past a separator a plain Undo and the verdicts as circles: Like in the rating's own
 * colour, Pass in red (which dislikes; Review calls it Dislike) with filled thumbs icons, and the
 * view's one filled answer, Accept or Review's Skip, named where there is room. Undo stays in place, disabled, with nothing to undo. Upscale runs at once; holding or
 * right-clicking it offers its settings and results, as Pass offers its reasons. Each create
 * trigger carries `data-menu`, so keys can find it.
 */
export function DeckBar(props: {
  undo?: { can: boolean; run: () => void };
  disabled: boolean;
  liked: boolean;
  dislike: (reason?: Reason) => void;
  like: () => void;
  accept: () => void;
  report: () => void;
  /** Gallery Review: Skip in place of Accept, and no reasons. */
  review?: boolean;
  mediaId?: number;
  menus?: DeckMenus;
}) {
  // The menus' suggestions are asked for once a result has shown for a moment.
  createEffect(
    () => props.mediaId,
    (id) => {
      if (id === undefined) return;
      const t = setTimeout(() => props.menus?.prepare(), PREPARE_AFTER);
      return () => clearTimeout(t);
    },
  );
  return (
    // Phones spread one row across the width; the tools narrow first, the circles keep 44 px. With no
    // result to make from, the bar is only as wide as Undo and the verdicts.
    <div
      class={[
        "max-md:[&>*]:flex-nowrap max-md:[&>*>div]:flex max-md:[&>*>div]:min-w-0",
        { "max-md:w-full max-md:[&>*]:w-full": !!props.menus },
      ]}
    >
      <ActionBar page dock>
        <div class="flex min-w-0 items-center text-muted max-md:flex-1 max-md:justify-between max-md:[&_button]:size-auto! max-md:[&_button]:min-h-11 max-md:[&_button]:min-w-0! max-md:[&_button]:flex-1 max-md:[&>*]:flex max-md:[&>*]:flex-1">
          <Show when={props.menus}>
            {(m) => (
              <>
                <For each={NAMED}>
                  {([label, key, icon]) => {
                    // A menu's suggestions are asked for as it is about to open.
                    const want = () => m().want(MODES[key]);
                    return (
                      <span class="flex" onPointerOver={want} onFocusIn={want} onClick={want}>
                        <Menu
                          label={label}
                          placement="top-start"
                          items={() => m()[key]?.() ?? []}
                          trigger={(p) => (
                            <NamedAction
                              {...p}
                              data-menu={key}
                              label={label}
                              icon={<Icon of={icon} />}
                              menu
                              disabled={!m()[key]}
                            />
                          )}
                        />
                      </span>
                    );
                  }}
                </For>
                <ContextMenu items={() => m().upscale()}>
                  <NamedAction
                    data-menu="upscale"
                    label="Upscale"
                    icon={<Icon of={Maximize2} />}
                    keys={SHORTCUTS.Deck.upscale.keys}
                    disabled={!m().upscaleNow}
                    onClick={() => m().upscaleNow?.()}
                  />
                </ContextMenu>
              </>
            )}
          </Show>
        </div>
        <Show when={props.menus}>
          <span aria-hidden="true" class="mx-1.5 h-6 w-px shrink-0 bg-separator max-md:mx-1" />
        </Show>
        <div
          class={["flex shrink-0 items-center gap-1.5", { "ml-2 max-md:ml-1": !props.menus }]}
          style={ROUND}
        >
          <Show when={props.undo}>
            {(u) => (
              <ActionButton
                label="Undo"
                keys={SHORTCUTS.Deck.undo.keys}
                disabled={!u().can}
                class="text-muted"
                onClick={() => u().run()}
              >
                <Icon of={Undo2} />
              </ActionButton>
            )}
          </Show>
          <ActionButton
            label="Like"
            keys={SHORTCUTS.Deck.like.keys}
            disabled={props.disabled}
            on={props.liked}
            class={[CIRCLE, LIKED]}
            onClick={props.like}
          >
            <Light to="down" class="inset-0 bg-star/25" />
            <Icon of={LIKE} class="relative fill-current" />
          </ActionButton>
          <ContextMenu
            items={() => [
              ...(props.review
                ? []
                : (Object.keys(REASONS) as Reason[]).map((r) => ({
                    label: REASONS[r],
                    onSelect: () => props.dislike(r),
                  }))),
              {
                label: "Report…",
                divider: !props.review,
                onSelect: props.report,
              },
            ]}
          >
            <ActionButton
              label={props.review ? "Dislike" : "Pass"}
              keys={SHORTCUTS.Deck.dislike.keys}
              disabled={props.disabled}
              class={[CIRCLE, PASSED]}
              onClick={() => props.dislike()}
            >
              <Light to="left" class="inset-0 bg-danger/25" />
              <Icon of={DISLIKE} class="relative fill-current" />
            </ActionButton>
          </ContextMenu>
          {/* The light rings the button from behind it. */}
          <span class="relative flex">
            <Light to="right" class="-inset-1 bg-star/40" />
            <ActionButton
              label={props.review ? "Skip" : "Accept"}
              keys={props.review ? SHORTCUTS.Deck.skip.keys : SHORTCUTS.Deck.accept.keys}
              variant="primary"
              class="@4xl:w-auto! @4xl:px-3"
              disabled={props.disabled}
              onClick={props.accept}
            >
              <Icon of={props.review ? SkipForward : Check} class="@4xl:hidden" />
              <span class="hidden @4xl:inline">{props.review ? "Skip" : "Accept"}</span>
            </ActionButton>
          </span>
        </div>
      </ActionBar>
    </div>
  );
}
