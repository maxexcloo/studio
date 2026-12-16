import type { JSX } from "@solidjs/web";
import { omit, Show } from "solid-js";

import { Button, type ButtonProps } from "./button";

/**
 * The icon-only action bar shared by the viewer, Compare and Dream; opaque, so nothing blurs over
 * moving media. Over media it takes the chrome surface; `page` gives a bar on the page, as Dream's,
 * the page's control surface instead. `dock` docks it at the bottom edge, inside a `dock-area`.
 */
export const ActionBar = (props: { page?: boolean; dock?: boolean; children: JSX.Element }) => (
  <div
    role="toolbar"
    class={[
      "pointer-events-auto flex flex-wrap items-center gap-0.5",
      props.dock ? "dock-bar" : "nest-bar",
      props.page
        ? "border-border bg-default text-foreground"
        : "border-on-media/10 bg-chrome text-on-media",
    ]}
  >
    {props.children}
  </div>
);

/** 48 px; a plain action narrows to the 44 px touch minimum in a container under 20rem. */
export function ActionButton(props: ButtonProps & { label: string; on?: boolean }) {
  const rest = omit(props, "on", "class");
  return (
    <Button
      variant="ghost"
      aria-pressed={props.on === undefined ? undefined : props.on ? "true" : "false"}
      {...rest}
      class={[
        "size-12! [&_svg]:size-[1.35rem]!",
        // A plain action takes its bar's colour; a primary keeps its own fill and size.
        (props.variant ?? "ghost") === "ghost" &&
          "text-current hover:bg-current/10 @max-xs:size-11!",
        props.class,
      ]}
    />
  );
}

/**
 * An action shown by name (with a caret when it opens a menu) in a container of at least 56rem, and as
 * its icon below that.
 */
export function NamedAction(
  props: ButtonProps & { label: string; icon: JSX.Element; menu?: boolean; on?: boolean },
) {
  const rest = omit(props, "icon", "menu", "class", "children");
  return (
    <ActionButton {...rest} class={["relative @4xl:w-auto! @4xl:gap-1 @4xl:px-3", props.class]}>
      <span class="contents @4xl:hidden">{props.icon}</span>
      <span class="hidden @4xl:inline">{props.label}</span>
      <Show when={props.menu}>
        <span
          aria-hidden="true"
          class="absolute right-2 bottom-2.5 size-0 border-x-[3px] border-t-[4px] border-x-transparent border-t-current opacity-60 @4xl:static"
        />
      </Show>
    </ActionButton>
  );
}
