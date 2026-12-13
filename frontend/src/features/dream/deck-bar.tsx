import type { JSX } from "@solidjs/web";
import { Check, Clapperboard, Flag, SkipForward, Sparkles, Undo2 } from "lucide";
import { Show } from "solid-js";

import { ActionBar, ActionButton } from "../../ui/action-bar";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { ContextMenu } from "../gallery/context-menu";
import { REASONS, type Reason } from "./verdict";

/** Below this the two bars no longer fit side by side at full size, so their controls narrow. */
const FIT = "@max-[21.5rem]:size-11!";

/** An icon action whose options open above it, marked with a small caret. */
function MenuButton(props: {
  label: string;
  items: MenuItem[];
  disabled?: boolean;
  children: JSX.Element;
}) {
  return (
    <Menu
      label={props.label}
      placement="top-start"
      items={props.items}
      trigger={(p) => (
        <ActionButton
          {...p}
          label={props.label}
          disabled={props.disabled}
          class={["relative", FIT]}
        >
          {props.children}
          <span
            aria-hidden="true"
            class="absolute right-2 bottom-2.5 size-0 border-x-[3px] border-t-[4px] border-x-transparent border-t-current opacity-60"
          />
        </ActionButton>
      )}
    />
  );
}

/** Undo beside the bar of Dislike, Like and Accept, the one filled verdict; holding or right-clicking Dislike offers its reasons. */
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
  /** Animate and AI around Undo, for the result shown. */
  menus?: { animate?: MenuItem[]; ai: MenuItem[] };
}) {
  // The press that opens Dislike's reasons ends in a click, which must not hide the card.
  let held = false;
  return (
    <div class="flex items-center gap-2">
      <ActionBar>
        <Show when={props.menus}>
          {(m) => (
            <MenuButton label="Animate" items={m().animate ?? []} disabled={!m().animate}>
              <Icon of={Clapperboard} />
            </MenuButton>
          )}
        </Show>
        <ActionButton label="Undo" class={FIT} disabled={!props.canUndo} onClick={props.undo}>
          <Icon of={Undo2} />
        </ActionButton>
        <Show when={props.menus}>
          {(m) => (
            <MenuButton label="AI" items={m().ai} disabled={props.disabled}>
              <Icon of={Sparkles} />
            </MenuButton>
          )}
        </Show>
      </ActionBar>
      <ActionBar>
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
            class={["active:bg-danger/25 active:text-danger", FIT]}
            onPointerDown={() => (held = false)}
            onClick={() => (held ? (held = false) : props.dislike())}
          >
            <Icon of={DISLIKE} />
          </ActionButton>
        </ContextMenu>
        <ActionButton
          label="Like"
          disabled={props.disabled}
          on={props.liked}
          class={["active:text-star", FIT]}
          onClick={props.like}
        >
          <Icon of={LIKE} class={{ "fill-star text-star": props.liked }} />
        </ActionButton>
        <ActionButton
          label={props.review ? "Skip" : "Accept"}
          disabled={props.disabled}
          class="w-16! bg-white! text-black! hover:bg-white/90! active:bg-white/70! @max-[21.5rem]:h-11! @max-[21.5rem]:w-12!"
          onClick={props.accept}
        >
          <Icon of={props.review ? SkipForward : Check} />
        </ActionButton>
      </ActionBar>
    </div>
  );
}
