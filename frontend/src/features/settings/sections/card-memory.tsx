import { Show } from "solid-js";

/** How full a graphics card's memory is: `Full` from 95%, `Tight` from 85%. */
export function cardFill(used: number, total: number) {
  const share = total > 0 ? Math.round((used / total) * 100) : 0;
  if (share >= 95) return { tone: "danger", cue: "Full" } as const;
  if (share >= 85) return { tone: "warning", cue: "Tight" } as const;
  return { tone: "default", cue: "" } as const;
}

/** The word after a card's memory figures, coloured as its meter. */
export const FillCue = (props: { cue: string; tone: string }) => (
  <Show when={props.cue}>
    <span class={props.tone === "danger" ? "text-danger" : "text-warning"}> · {props.cue}</span>
  </Show>
);
