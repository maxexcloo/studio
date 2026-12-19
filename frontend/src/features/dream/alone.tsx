import { Check, SkipForward, Undo2 } from "lucide";

import { ActionBar, ActionButton, NamedAction } from "../../ui/action-bar";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import { ROUND } from "./deck-bar";

/** Media Alone's Undo and verdicts, floating over the result at the screen's foot while its controls show. */
export default function AloneVerdicts(props: {
  /** Shown with the media's other controls. */
  shown: boolean;
  disabled: boolean;
  liked: boolean;
  dislike: () => void;
  like: () => void;
  accept: () => void;
  review?: boolean;
  undo: { can: boolean; run: () => void };
}) {
  return (
    <div
      data-no-swipe
      class="pointer-events-none absolute inset-x-0 bottom-0 z-(--layer-raised) flex justify-center pb-(--safe-bottom)"
    >
      <div
        inert={!props.shown}
        class={[
          "mb-3 transition-opacity duration-(--duration-base)",
          { "opacity-0": !props.shown },
        ]}
      >
        <ActionBar>
          <div class="flex items-center gap-1" style={ROUND}>
            <ActionButton label="Undo" disabled={!props.undo.can} onClick={() => props.undo.run()}>
              <Icon of={Undo2} />
            </ActionButton>
            <ActionButton
              label="Like"
              disabled={props.disabled}
              on={props.liked}
              onClick={props.like}
            >
              <Icon of={LIKE} class={{ "fill-star text-star": props.liked }} />
            </ActionButton>
            <ActionButton
              label={props.review ? "Dislike" : "Pass"}
              disabled={props.disabled}
              onClick={props.dislike}
            >
              <Icon of={DISLIKE} />
            </ActionButton>
            <NamedAction
              label={props.review ? "Skip" : "Accept"}
              icon={<Icon of={props.review ? SkipForward : Check} />}
              variant="primary"
              disabled={props.disabled}
              onClick={props.accept}
            />
          </div>
        </ActionBar>
      </div>
    </div>
  );
}
