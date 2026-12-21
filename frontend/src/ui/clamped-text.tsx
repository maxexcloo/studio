import { createSignal } from "solid-js";

/** A status or error line in tight space: two lines at most, all of it on hover or tap. */
export function ClampedText(props: { text: string; class?: string }) {
  const [full, setFull] = createSignal(false);
  return (
    <span
      class={["block min-w-0 wrap-break-word", { "line-clamp-2": !full() }, props.class]}
      title={props.text}
      onClick={() => setFull((f) => !f)}
    >
      {props.text}
    </span>
  );
}
