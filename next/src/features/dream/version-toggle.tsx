import { For } from "solid-js";

/** Original | Current as two segments, the shown one highlighted, on the media's bottom-left. */
export function VersionToggle(props: {
  original: boolean;
  onChange: (original: boolean) => void;
  current: string;
  hidden: boolean;
}) {
  return (
    <div
      role="group"
      aria-label="Version"
      class={[
        "absolute bottom-3 left-3 flex h-11 rounded-full bg-black/60 p-1 text-sm text-white transition-opacity duration-(--duration-base)",
        { "pointer-events-none opacity-0": props.hidden },
      ]}
    >
      <For each={[false, true]}>
        {(on) => (
          <button
            type="button"
            aria-pressed={props.original === on ? "true" : "false"}
            onClick={(e) => {
              e.stopPropagation();
              props.onChange(on);
            }}
            class={["rounded-full px-3", { "bg-white text-black": props.original === on }]}
          >
            {on ? "Original" : props.current}
          </button>
        )}
      </For>
    </div>
  );
}
