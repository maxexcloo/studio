import type { JSX } from "@solidjs/web";
import { Check, Clapperboard, EyeOff, Flag, SkipForward, Sparkles, Star, Undo2 } from "lucide";
import { Show } from "solid-js";

import { ActionBar, ActionButton } from "../../ui/action-bar";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { ContextMenu } from "../gallery/context-menu";
import { REASONS, type Reason } from "./verdict";

/** An icon action in the bar whose options open above it, marked with a small caret. */
function MenuButton(props: { label: string; items: MenuItem[]; children: JSX.Element }) {
  return (
    <Menu
      label={props.label}
      placement="top-start"
      items={props.items}
      trigger={(p) => (
        <ActionButton {...p} label={props.label} class="relative">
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

/** Undo, Hide, Star and Accept in the viewer's bar; holding or right-clicking Hide offers its reasons. */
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
  /** Animate ▾ before Undo and AI ▾ after Accept, for the result shown. */
  menus?: { animate?: MenuItem[]; ai: MenuItem[] };
}) {
  return (
    <ActionBar>
      <Show when={props.menus?.animate}>
        {(items) => (
          <MenuButton label="Animate" items={items()}>
            <Icon of={Clapperboard} />
          </MenuButton>
        )}
      </Show>
      <ActionButton label="Undo" isDisabled={!props.canUndo} onClick={props.undo}>
        <Icon of={Undo2} />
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
        <ActionButton label="Hide" isDisabled={props.disabled} onClick={() => props.dislike()}>
          <Icon of={EyeOff} />
        </ActionButton>
      </ContextMenu>
      <ActionButton label="Star" isDisabled={props.disabled} on={props.liked} onClick={props.like}>
        <Icon of={Star} class={{ "fill-current": props.liked }} />
      </ActionButton>
      <ActionButton
        label={props.review ? "Skip" : "Accept"}
        isDisabled={props.disabled}
        class="rounded-full! bg-white! text-black! hover:bg-white/90!"
        onClick={props.accept}
      >
        <Icon of={props.review ? SkipForward : Check} />
      </ActionButton>
      <Show when={props.menus}>
        {(m) => (
          <MenuButton label="AI" items={m().ai}>
            <Icon of={Sparkles} />
          </MenuButton>
        )}
      </Show>
    </ActionBar>
  );
}
