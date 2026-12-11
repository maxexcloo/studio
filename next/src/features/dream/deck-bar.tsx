import { Check, Flag, SkipForward, Undo2 } from "lucide";

import { ActionBar, ActionButton } from "../../ui/action-bar";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import { ContextMenu } from "../gallery/context-menu";
import { REASONS, type Reason } from "./verdict";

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
}) {
  // The press that opens Dislike's reasons ends in a click, which must not hide the card.
  let held = false;
  return (
    <div class="flex items-center gap-2">
      <ActionBar>
        <ActionButton label="Undo" disabled={!props.canUndo} onClick={props.undo}>
          <Icon of={Undo2} />
        </ActionButton>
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
            class="active:bg-danger/25 active:text-danger"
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
          class="active:text-star"
          onClick={props.like}
        >
          <Icon of={LIKE} class={{ "fill-star text-star": props.liked }} />
        </ActionButton>
        <ActionButton
          label={props.review ? "Skip" : "Accept"}
          disabled={props.disabled}
          class="w-16! bg-white! text-black! hover:bg-white/90! active:bg-white/70!"
          onClick={props.accept}
        >
          <Icon of={props.review ? SkipForward : Check} />
        </ActionButton>
      </ActionBar>
    </div>
  );
}
