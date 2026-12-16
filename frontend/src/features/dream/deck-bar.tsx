import {
  Check,
  Clapperboard,
  Ellipsis,
  Flag,
  Info,
  Maximize2,
  RefreshCw,
  SkipForward,
  Undo2,
  WandSparkles,
} from "lucide";
import { For, Show } from "solid-js";

import { desktop } from "../../lib/viewport";
import { ActionBar, ActionButton, NamedAction } from "../../ui/action-bar";
import { ContextMenu } from "../../ui/context-menu";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import type { DeckMenus } from "./menus";
import type { Fling } from "./release";
import { REASONS, type Reason } from "./verdict";

const NAMED = [
  ["Animate", "animate", Clapperboard],
  ["Edit", "edit", WandSparkles],
  ["Recreate", "recreate", RefreshCw],
  ["Upscale", "upscale", Maximize2],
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
      "pointer-events-none absolute rounded-(--field-radius) opacity-0 transition-opacity duration-(--duration-fast)",
      props.class,
    ]}
  />
);

const Divider = () => <span class="mx-1 h-6 w-px shrink-0 bg-border max-md:mx-0 @max-xs:hidden" />;

/**
 * A deck's bar: the create menus, then Details and ⋯, then Undo and the verdicts beside the answer:
 * Like, Pass (which dislikes; Review calls it Dislike) and Accept, or Review's Skip. Phones keep Animate, Edit and
 * Recreate as the viewer does and fold Upscale and Details into ⋯.
 * Holding or right-clicking Pass offers its reasons. Each create menu's trigger carries
 * `data-menu`, so keys can open it.
 */
export function DeckBar(props: {
  canUndo: boolean;
  undo: () => void;
  disabled: boolean;
  liked: boolean;
  dislike: (reason?: Reason) => void;
  like: () => void;
  accept: () => void;
  report: () => void;
  details?: () => void;
  /** Gallery Review: Skip in place of Accept, and no reasons. */
  review?: boolean;
  menus?: DeckMenus;
}) {
  const named = () => (desktop() ? NAMED : NAMED.slice(0, 3));
  const more = (): MenuItem[] => {
    const m = props.menus;
    const folded: MenuItem[] = [
      ...(!desktop() && props.details
        ? [{ label: "Details", icon: <Icon of={Info} />, onSelect: props.details }]
        : []),
      ...(!desktop() && m
        ? [{ label: "Upscale", icon: <Icon of={Maximize2} />, items: m.upscale }]
        : []),
    ];
    return [
      ...folded,
      ...(m?.more ?? []).map((i, n) => (n ? i : { ...i, divider: folded.length > 0 })),
    ];
  };
  return (
    // Phones spread one row across the width at the 44 px touch size, narrowing on the narrowest.
    <div class="max-md:w-full max-md:[&_button]:size-11! max-md:[&_button]:min-w-0! max-md:[&>*]:w-full max-md:[&>*]:flex-nowrap max-md:[&>*]:justify-between max-md:[&>*]:gap-0 max-md:[&>*>div]:flex max-md:[&>*>div]:min-w-0">
      <ActionBar page>
        <Show when={props.menus}>
          {(m) => (
            <>
              <For each={named()}>
                {([label, key, icon]) => {
                  // A menu's suggestions are asked for as it is about to open.
                  const want = () => key !== "upscale" && m().want(MODES[key]);
                  return (
                    <span class="contents" onPointerOver={want} onFocusIn={want} onClick={want}>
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
                            class={key === "animate" ? "@max-xs:hidden" : undefined}
                          />
                        )}
                      />
                    </span>
                  );
                }}
              </For>
              <Divider />
            </>
          )}
        </Show>
        <Show when={desktop() && props.details}>
          {(open) => (
            <ActionButton label="Details" disabled={props.disabled} onClick={() => open()()}>
              <Icon of={Info} />
            </ActionButton>
          )}
        </Show>
        <Show when={more().length}>
          <Menu
            label="More"
            placement="top-end"
            items={more()}
            trigger={(p) => (
              <ActionButton {...p} label="More" disabled={props.disabled}>
                <Icon of={Ellipsis} />
              </ActionButton>
            )}
          />
        </Show>
        <Divider />
        <ActionButton label="Undo" disabled={!props.canUndo} onClick={props.undo}>
          <Icon of={Undo2} />
        </ActionButton>
        <ActionButton
          label="Like"
          disabled={props.disabled}
          on={props.liked}
          class="relative active:text-star"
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
            class="relative active:bg-danger/25 active:text-danger"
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
      </ActionBar>
    </div>
  );
}
