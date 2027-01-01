import type { JSX } from "@solidjs/web";
import { ChevronDown, CircleAlert, Sparkles } from "lucide";
import { createSignal, Show } from "solid-js";

import { Spinner } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import { fold, tapToClose } from "./unfolded";

/**
 * A call, or several calls of one tool, under its name: its state, what follows the name, and a
 * body that mounts once it opens. `quiet` is the muted line a lookup shows as.
 */
export function Fold(props: {
  state: "busy" | "failed" | "done";
  title: string;
  quiet: boolean;
  extra?: JSX.Element;
  onToggle?: (open: boolean) => void;
  ref?: (el: HTMLDetailsElement) => void;
  children: JSX.Element;
}) {
  const [open, setOpen] = createSignal(false);
  let details!: HTMLDetailsElement;
  return (
    <details
      ref={(el) => {
        details = el;
        props.ref?.(el);
      }}
      class="below-bars min-w-0"
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
        props.onToggle?.(e.currentTarget.open);
      }}
    >
      <summary
        class={[
          "flex min-h-6 min-w-0 cursor-pointer list-none items-center gap-2 text-sm",
          props.quiet ? "text-muted hover:text-foreground" : "font-medium",
        ]}
      >
        <Show when={props.state !== "busy"} fallback={<Spinner />}>
          <Icon
            of={props.state === "failed" ? CircleAlert : Sparkles}
            class={["size-4 shrink-0", props.state === "failed" ? "text-danger" : "text-muted"]}
          />
        </Show>
        {/* What follows the name gives way first; a name as wide as the card leaves room for its icons. */}
        <span class="max-w-[calc(100%-4rem)] shrink-0 truncate">{props.title}</span>
        {props.extra}
        <span class={props.quiet ? "" : "flex-1"} />
        <Icon
          of={ChevronDown}
          class={["size-4 shrink-0 text-muted transition-transform", { "rotate-180": open() }]}
        />
      </summary>
      <Show when={open()}>
        <div class="space-y-2 pt-2" {...tapToClose(() => fold(details))}>
          {props.children}
        </div>
      </Show>
    </details>
  );
}
