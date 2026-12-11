import { Check, Flag, SkipForward, Undo2 } from "lucide";

import { ActionBar, ActionButton } from "../../ui/action-bar";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import { ContextMenu } from "../gallery/context-menu";
import { REASONS, type Reason } from "./verdict";

/** Undo, Dislike, Like and Accept in the viewer's bar; holding or right-clicking Dislike offers its reasons. */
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
    <ActionBar>
      <ActionButton label="Undo" disabled={!props.canUndo} onClick={props.undo}>
        <Icon of={Undo2} />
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
          onPointerDown={() => (held = false)}
          onClick={() => (held ? (held = false) : props.dislike())}
        >
          <Icon of={DISLIKE} />
        </ActionButton>
      </ContextMenu>
      <ActionButton label="Like" disabled={props.disabled} on={props.liked} onClick={props.like}>
        <Icon of={LIKE} class={{ "fill-current": props.liked }} />
      </ActionButton>
      <ActionButton
        label={props.review ? "Skip" : "Accept"}
        disabled={props.disabled}
        class="bg-white! text-black! hover:bg-white/90!"
        onClick={props.accept}
      >
        <Icon of={props.review ? SkipForward : Check} />
      </ActionButton>
    </ActionBar>
  );
}
