import type { JSX } from "@solidjs/web";
import { omit, Show } from "solid-js";

import { withKeys } from "../lib/shortcuts";
import { desktop } from "../lib/viewport";
import { Button, type ButtonProps } from "./button";

/**
 * The action bar shared by the viewer, Compare and Dream; opaque, so nothing blurs over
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

/** A hairline between a bar's groups of actions. */
export const BarDivider = () => (
  <span aria-hidden="true" class="mx-1.5 h-6 w-px shrink-0 bg-separator max-md:mx-1" />
);

/**
 * 48 px; a plain action narrows to the 44 px touch minimum in a container under 20rem. A `mark`
 * (Like, Dislike, Save) that is on shows by its filled icon, without a toggle's fill.
 */
export function ActionButton(props: ButtonProps & { label: string; on?: boolean; mark?: boolean }) {
  const rest = omit(props, "on", "mark", "class");
  return (
    <Button
      variant="ghost"
      aria-pressed={props.on === undefined ? undefined : props.on ? "true" : "false"}
      data-mark={props.mark ? "" : undefined}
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
 * A create action (Animate, Edit, Recreate, Upscale): its name on desktop, with a small arrow where
 * a press opens a menu, and its icon alone on phones, or with `compact` where a bar has no room
 * for names. `iconed` keeps the icon before the name, as Browse's viewer does.
 */
export function NamedAction(
  props: ButtonProps & {
    label: string;
    icon: JSX.Element;
    menu?: boolean;
    iconed?: boolean;
    compact?: boolean;
  },
) {
  const rest = omit(props, "label", "icon", "menu", "iconed", "compact", "class", "children");
  return (
    <Show
      when={desktop() && !props.compact}
      fallback={
        <ActionButton {...rest} label={props.label} class={props.class}>
          {props.icon}
        </ActionButton>
      }
    >
      <Button
        variant="ghost"
        {...rest}
        menu={props.menu}
        title={props.keys && withKeys(props.label, props.keys)}
        class={[
          "h-12! px-3 text-sm text-current hover:bg-current/10",
          props.iconed ? "gap-1.5" : "gap-1 [&_svg]:size-3.5!",
          props.class,
        ]}
      >
        {props.iconed && props.icon}
        {props.label}
      </Button>
    </Show>
  );
}
