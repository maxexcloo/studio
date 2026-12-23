import type { JSX } from "@solidjs/web";

/** What a switch or choice reveals, growing open and shut (`.expand`); it stays mounted while shut. */
export const Reveal = (props: { when: boolean; class?: string; children: JSX.Element }) => (
  <div class={["expand", props.class]} hidden={!props.when}>
    {props.children}
  </div>
);
