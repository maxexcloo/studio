import {
  Check,
  Clapperboard,
  Flag,
  Maximize2,
  Pencil,
  RefreshCw,
  SkipForward,
  Undo2,
} from "lucide";
import { createEffect, For, Show } from "solid-js";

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
const CIRCLE = "relative border border-border bg-default";
/** Rounds the verdicts' buttons whole, through the radius their controls read. */
export const ROUND = { "--field-radius": "9999px" };

/**
 * A deck's bar, one row at every width: the create menus, Upscale and Undo as quiet tools, and
 * after a gap the verdicts as circles: Like, Pass (which dislikes; Review calls it Dislike) and the
 * filled answer, Accept or Review's Skip. Undo stays in place, disabled, with nothing to undo. Upscale runs at once; holding or right-clicking it offers its settings and
 * results, as Pass offers its reasons. Each create trigger carries `data-menu`, so keys can find it.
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
  menus?: DeckMenus;
}) {
  // The menus' suggestions are asked for once a result has shown for a moment.
  createEffect(
    () => props.menus,
    (m) => {
      const t = setTimeout(() => m?.prepare(), PREPARE_AFTER);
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
                          items={m()[key] ?? []}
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
                <ContextMenu items={() => m().upscale}>
                  <NamedAction
                    data-menu="upscale"
                    label="Upscale"
                    icon={<Icon of={Maximize2} />}
                    onClick={() => m().upscaleNow()}
                  />
                </ContextMenu>
              </>
            )}
          </Show>
          <Show when={props.undo}>
            {(u) => (
              <ActionButton label="Undo" disabled={!u().can} onClick={() => u().run()}>
                <Icon of={Undo2} />
              </ActionButton>
            )}
          </Show>
        </div>
        <div class="ml-2 flex shrink-0 items-center gap-1.5 max-md:ml-1" style={ROUND}>
          <ActionButton
            label="Like"
            disabled={props.disabled}
            on={props.liked}
            class={[CIRCLE, "active:text-star"]}
            onClick={props.like}
          >
            <Light to="up" class="inset-0 bg-brand" />
            <Icon of={LIKE} class={["relative", { "fill-star text-star": props.liked }]} />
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
                icon: <Icon of={Flag} />,
                divider: !props.review,
                onSelect: props.report,
              },
            ]}
          >
            <ActionButton
              label={props.review ? "Dislike" : "Pass"}
              disabled={props.disabled}
              class={[CIRCLE, "active:bg-danger/25 active:text-danger"]}
              onClick={() => props.dislike()}
            >
              <Light to="left" class="inset-0 bg-danger/25" />
              <Icon of={DISLIKE} class="relative" />
            </ActionButton>
          </ContextMenu>
          {/* The light rings the button from behind it. */}
          <span class="relative flex">
            <Light to="right" class="-inset-1 bg-accent/40" />
            <NamedAction
              label={props.review ? "Skip" : "Accept"}
              icon={<Icon of={props.review ? SkipForward : Check} />}
              variant="primary"
              disabled={props.disabled}
              onClick={props.accept}
            />
          </span>
        </div>
      </ActionBar>
    </div>
  );
}
