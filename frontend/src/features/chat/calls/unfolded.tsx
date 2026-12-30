import type { JSX } from "@solidjs/web";
import { createEffect, onCleanup } from "solid-js";

import { CopyButton } from "../../../ui/notices/copy-button";

const selected = () => !!window.getSelection()?.toString();

/** What `closes` on a tap of its words: never one that selects them, lets a selection go or is on a control. */
export function tapToClose(close: () => void) {
  let had = false;
  return {
    onPointerDown: () => (had = selected()),
    onClick: (e: MouseEvent) => {
      if ((e.target as HTMLElement).closest("a,button,summary,[data-id]")) return;
      // The message under it shows its actions on a tap of its own.
      e.stopPropagation();
      if (!had && !selected()) close();
    },
  };
}

/** Folds a `<details>` and keeps its heading in view. */
export function fold(details: HTMLDetailsElement) {
  details.open = false;
  details.scrollIntoView({ block: "nearest" });
}

/**
 * Long words unfolded in a chat: a box that scrolls on its own past a part of the screen, with Copy
 * held in its corner. A tap on the words folds them again.
 */
export function Unfolded(props: {
  /** What Copy takes. */
  text: string;
  onClose: () => void;
  /** Keeps to the end as words arrive, until scrolled up. */
  follow?: boolean;
  class?: string;
  children?: JSX.Element;
}) {
  let box!: HTMLDivElement;
  let end = true;
  // However many words a frame brings, the box is read and scrolled once.
  let frame = 0;
  onCleanup(() => cancelAnimationFrame(frame));
  createEffect(
    () => props.follow && props.text,
    (text) => {
      if (text && end)
        frame ||= requestAnimationFrame(() => {
          frame = 0;
          if (end) box.scrollTop = box.scrollHeight;
        });
    },
  );
  return (
    <div class={["relative", props.class]}>
      <div
        ref={box}
        class="max-h-[40dvh] cursor-pointer overflow-y-auto pr-12 whitespace-pre-wrap select-text [overflow-wrap:anywhere]"
        onScroll={() => (end = box.scrollHeight - box.scrollTop - box.clientHeight < 24)}
        {...tapToClose(() => props.onClose())}
      >
        {props.children ?? props.text}
      </div>
      <CopyButton text={props.text} class="absolute top-0 right-0 text-muted" />
    </div>
  );
}
