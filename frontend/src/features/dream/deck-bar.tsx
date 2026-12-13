import {
  Check,
  Clapperboard,
  Ellipsis,
  Flag,
  RefreshCw,
  SkipForward,
  Undo2,
  WandSparkles,
} from "lucide";
import { createSignal, For, onCleanup, Show } from "solid-js";

import { ActionBar, ActionButton, NamedAction } from "../../ui/action-bar";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { ContextMenu } from "../gallery/context-menu";
import type { DeckMenus } from "./menus";
import { REASONS, type Reason } from "./verdict";

const NAMED = [
  ["Animate", Clapperboard],
  ["Edit", WandSparkles],
  ["Recreate", RefreshCw],
] as const;

/** Phones, where eight slots no longer fit and Undo moves into ⋯; Tailwind's `max-[25rem]` is the same query. */
const COMPACT = matchMedia("(width < 25rem)");

/**
 * The viewer's bar for a deck: Animate, Edit and Recreate then Undo on the left, Like, Dislike and
 * ⋯ and Accept (the one filled verdict) on the right. Holding or right-clicking Dislike offers its
 * reasons.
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
  /** Gallery Review: Skip in place of Accept, and no reasons. */
  review?: boolean;
  menus?: DeckMenus;
}) {
  // The press that opens Dislike's reasons ends in a click, which must not hide the card.
  let held = false;
  const [compact, setCompact] = createSignal(COMPACT.matches);
  const watch = () => setCompact(COMPACT.matches);
  COMPACT.addEventListener("change", watch);
  onCleanup(() => COMPACT.removeEventListener("change", watch));
  const more = () => [
    ...(compact()
      ? [
          {
            label: "Undo",
            icon: <Icon of={Undo2} />,
            onSelect: props.undo,
            disabled: !props.canUndo,
          },
        ]
      : []),
    ...(props.menus?.more ?? []),
  ];
  const items = (label: string) => {
    const m = props.menus;
    return label === "Animate" ? m?.animate : label === "Edit" ? m?.edit : m?.recreate;
  };
  return (
    <div class="max-md:w-full max-md:[&>*]:w-full max-md:[&>*]:justify-between">
      <ActionBar page>
        <For each={props.menus ? NAMED : []}>
          {([label, icon]) => (
            <Menu
              label={label}
              placement="top-start"
              items={items(label) ?? []}
              trigger={(p) => (
                <NamedAction
                  {...p}
                  label={label}
                  icon={<Icon of={icon} />}
                  menu
                  disabled={!items(label)}
                  class={label === "Animate" ? "@max-xs:hidden" : undefined}
                />
              )}
            />
          )}
        </For>
        <ActionButton
          label="Undo"
          class="max-[25rem]:hidden"
          disabled={!props.canUndo}
          onClick={props.undo}
        >
          <Icon of={Undo2} />
        </ActionButton>
        <span class="mx-1 h-6 w-px bg-border max-md:ml-auto" />
        <ActionButton
          label="Like"
          disabled={props.disabled}
          on={props.liked}
          class="active:text-star"
          onClick={props.like}
        >
          <Icon of={LIKE} class={{ "fill-star text-star": props.liked }} />
        </ActionButton>
        <ContextMenu
          onOpenChange={(open) => open && (held = true)}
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
            label="Dislike"
            disabled={props.disabled}
            class="active:bg-danger/25 active:text-danger"
            onPointerDown={() => (held = false)}
            onClick={() => (held ? (held = false) : props.dislike())}
          >
            <Icon of={DISLIKE} />
          </ActionButton>
        </ContextMenu>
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
        <ActionButton
          label={props.review ? "Skip" : "Accept"}
          variant="primary"
          class="@max-xs:size-11!"
          disabled={props.disabled}
          onClick={props.accept}
        >
          <Icon of={props.review ? SkipForward : Check} />
        </ActionButton>
      </ActionBar>
    </div>
  );
}
