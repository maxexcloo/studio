import { createSignal } from "solid-js";

/**
 * A small sign in a corner that a picture is still sharpening or a clip still loading: an arc that
 * turns, or fills to `value` (0–100) where progress is known. It fades in after half a second, so a
 * quick load never shows it, Reduce Motion included, and it lays out nothing: its parent is
 * `relative` and places it with `class`.
 */
export const LoadingSign = (props: { value?: number; class?: string }) => (
  <span
    role="status"
    aria-label="Loading"
    class={[
      "pointer-events-none absolute size-4 animate-[fade_var(--duration-base)_var(--ease-out)_500ms_both] drop-shadow-[0_0_2px_rgb(0_0_0/0.6)]",
      props.class,
    ]}
  >
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke-width="2"
      class={["size-full", props.value === undefined ? "spinner-spin" : "-rotate-90"]}
    >
      <circle cx="8" cy="8" r="6" class="stroke-white/35" />
      <circle
        cx="8"
        cy="8"
        r="6"
        pathLength="100"
        stroke-linecap="round"
        stroke-dasharray={`${props.value ?? 25} 100`}
        class="stroke-white"
      />
    </svg>
  </span>
);

/**
 * Whether media is still loading, for `LoadingSign`: a picture until it loads or fails (`image`'s
 * handlers), a video while it loads or stalls mid-play (`video`, given the element).
 */
export function useLoading() {
  const [loading, setLoading] = createSignal(true, { ownedWrite: true });
  const done = () => setLoading(false);
  return {
    loading,
    image: { onLoad: done, onError: done },
    video: (v: HTMLVideoElement) => {
      for (const name of ["loadstart", "waiting", "seeking"])
        v.addEventListener(name, () => setLoading(true));
      for (const name of ["canplay", "playing", "seeked", "error"]) v.addEventListener(name, done);
      if (v.readyState >= v.HAVE_FUTURE_DATA) done();
    },
  };
}
