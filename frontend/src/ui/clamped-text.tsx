import { createSignal } from "solid-js";

/** A status, error or prompt line in tight space: two lines at most, all of it on tap or key press. */
export function ClampedText(props: { text: string; class?: string; smooth?: boolean }) {
  const [full, setFull] = createSignal(false);
  return (
    <button
      type="button"
      aria-expanded={full() ? "true" : "false"}
      class={[
        "block min-w-0 cursor-pointer rounded-sm text-left wrap-break-word outline-none focus-visible:status-focused",
        props.smooth
          ? [
              "overflow-clip motion-safe:transition-[max-height] motion-safe:[interpolate-size:allow-keywords] duration-(--duration-base) ease-(--ease-out)",
              full() ? "max-h-max" : "line-clamp-2 max-h-[2lh]",
            ]
          : !full() && "line-clamp-2",
        props.class,
      ]}
      title={props.text}
      onClick={() => setFull((f) => !f)}
    >
      {props.text}
    </button>
  );
}
