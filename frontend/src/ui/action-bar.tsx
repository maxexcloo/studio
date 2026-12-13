import type { JSX } from "@solidjs/web";
import { omit } from "solid-js";

import { Button, type ButtonProps } from "./button";

/**
 * The icon-only action bar shared by the viewer, Compare and Dream; opaque, so nothing blurs over
 * moving media. Over media it takes the chrome surface; `page` gives a bar on the page, as Dream's,
 * the page's control surface instead.
 */
export const ActionBar = (props: { page?: boolean; children: JSX.Element }) => (
  <div
    role="toolbar"
    class={[
      "pointer-events-auto flex flex-wrap items-center gap-0.5 nest-bar border shadow-overlay",
      props.page
        ? "border-border bg-default text-foreground"
        : "border-white/10 bg-chrome text-white",
    ]}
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
        "size-12! [&_svg]:size-[1.35rem]!",
        // A plain action takes its bar's colour; a primary keeps its own fill.
        (props.variant ?? "ghost") === "ghost" && "text-current hover:bg-current/10",
        props.class,
      ]}
    />
  );
}
