import { Show } from "solid-js";

import { Spinner } from "../marks/empty";

/**
 * A picture being made, filling the positioned, clipped tile it sits in: a glow and a passing sheen
 * until its first partial `src`, then that partial, blurred, with the sheen still crossing it.
 */
export const GeneratingPreview = (props: {
  src?: string;
  /** 0–100, drawn as a thin bar along the foot. */
  progress?: number;
  /** Off where the tile shows a spinner of its own. */
  showSpinner?: boolean;
}) => (
  <span
    aria-hidden="true"
    class="absolute inset-0 animate-shimmer overflow-hidden rounded-[inherit]"
  >
    <Show
      when={props.src}
      fallback={
        <>
          <span class="generating-glow absolute inset-0" />
          <Show when={props.showSpinner !== false}>
            <span class="absolute inset-0 grid place-items-center text-muted">
              <Spinner />
            </span>
          </Show>
        </>
      }
    >
      {(src) => (
        <img src={src()} alt="" class="size-full scale-110 object-cover opacity-80 blur-md" />
      )}
    </Show>
    <Show when={props.progress !== undefined}>
      <span
        class="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-brand transition-transform duration-(--duration-base)"
        style={{ transform: `scaleX(${props.progress! / 100})` }}
      />
    </Show>
  </span>
);
