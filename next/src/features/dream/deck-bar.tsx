import { Check, EyeOff, Flag, SkipForward, Star, Undo2 } from "lucide";

import { ActionBar, ActionButton } from "../../ui/action-bar";
import { Icon } from "../../ui/icon";
import { ContextMenu } from "../gallery/context-menu";
import { REASONS, type Reason } from "./verdict";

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
}) {
  return (
    <ActionBar>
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
        class="bg-white! text-black! hover:bg-white/90!"
        onClick={props.accept}
      >
        <Icon of={props.review ? SkipForward : Check} />
      </ActionButton>
    </ActionBar>
  );
}
