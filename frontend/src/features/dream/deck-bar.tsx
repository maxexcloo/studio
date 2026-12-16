import {
  Check,
  Clapperboard,
  Flag,
  Info,
  Maximize2,
  RefreshCw,
  SkipForward,
  Undo2,
  WandSparkles,
} from "lucide";
import { For, Show } from "solid-js";

import { ActionBar, ActionButton, NamedAction } from "../../ui/action-bar";
import { ContextMenu } from "../../ui/context-menu";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import type { DeckMenus } from "./menus";
import type { Fling } from "./release";
import { REASONS, type Reason } from "./verdict";

const NAMED = [
  ["Animate", "animate", Clapperboard],
  ["Edit", "edit", WandSparkles],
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
      "pointer-events-none absolute rounded-(--field-radius) opacity-0 transition-opacity duration-(--duration-fast)",
      props.class,
    ]}
  />
);

const Divider = () => <span class="mx-1 h-6 w-px shrink-0 bg-border max-md:mx-0 @max-xs:hidden" />;

/**
 * A deck's bar, one row at every width: the create menus and Upscale, then Details, the verdicts
 * and the answer: Pass (which dislikes; Review calls it Dislike), Like and Accept, or Review's
 * Skip, with Undo before them unless the page's header holds it. Upscale runs at once; holding or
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
  details?: () => void;
  /** Gallery Review: Skip in place of Accept, and no reasons. */
  review?: boolean;
  menus?: DeckMenus;
}) {
  return (
    // Phones spread one row across the width at the 44 px touch size, narrowing on the narrowest.
    <div class="max-md:w-full max-md:[&_button]:size-11! max-md:[&_button]:min-w-0! max-md:[&>*]:w-full max-md:[&>*]:flex-nowrap max-md:[&>*]:justify-between max-md:[&>*]:gap-0 max-md:[&>*>div]:flex max-md:[&>*>div]:min-w-0">
      <ActionBar page>
        <Show when={props.menus}>
          {(m) => (
            <>
              <For each={NAMED}>
                {([label, key, icon]) => {
                  // A menu's suggestions are asked for as it is about to open.
                  const want = () => m().want(MODES[key]);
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
              <Divider />
            </>
          )}
        </Show>
        <Show when={props.details}>
          {(open) => (
            <ActionButton label="Details" disabled={props.disabled} onClick={() => open()()}>
              <Icon of={Info} />
            </ActionButton>
          )}
        </Show>
        <Show when={props.undo}>
          {(u) => (
            <ActionButton label="Undo" disabled={!u().can} onClick={() => u().run()}>
              <Icon of={Undo2} />
            </ActionButton>
          )}
        </Show>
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
