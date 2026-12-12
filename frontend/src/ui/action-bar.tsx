import type { JSX } from "@solidjs/web";
import { omit } from "solid-js";

import { Button, type ButtonProps } from "./button";

/** The icon-only action bar shared by the viewer and Dream; opaque, so nothing blurs over moving media. */
export const ActionBar = (props: { children: JSX.Element }) => (
  <div
    role="toolbar"
    class="pointer-events-auto flex items-center gap-0.5 rounded-full border border-white/10 bg-chrome p-1 text-white shadow-[0_8px_32px_rgb(0_0_0/0.5)]"
  >
    {props.children}
  </div>
);

export function ActionButton(props: ButtonProps & { label: string; on?: boolean }) {
  const rest = omit(props, "on", "class");
  return (
    <Button
      variant="ghost"
      aria-pressed={props.on === undefined ? undefined : props.on ? "true" : "false"}
      {...rest}
      class={[
        "size-12! rounded-full text-white transition-transform duration-(--duration-fast) hover:bg-white/10 active:scale-90 [&_svg]:size-[1.35rem]!",
        props.class,
      ]}
    />
  );
}
