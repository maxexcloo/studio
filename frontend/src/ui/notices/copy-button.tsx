import type { JSX } from "@solidjs/web";
import { Check, Copy } from "lucide";
import { createSignal } from "solid-js";

import { Button } from "../buttons/button";
import { Icon } from "../marks/icon";
import { copy } from "./clipboard";

/** Copy, with a check and the name Copied for a moment as its only confirmation; any children show before the icon. */
export function CopyButton(props: {
  text: string;
  label?: string;
  variant?: "ghost" | "secondary";
  size?: "sm" | "md";
  disabled?: boolean;
  class?: string;
  children?: JSX.Element;
}) {
  // The text copied, so the check stays with it rather than with a later item.
  const [done, setDone] = createSignal<string>();
  const name = () => (done() === props.text ? "Copied" : (props.label ?? "Copy"));
  return (
    <Button
      size={props.size ?? "sm"}
      variant={props.variant ?? "ghost"}
      class={props.class}
      disabled={props.disabled}
      // Icon-only without text, at the touch width of the other icon buttons.
      label={props.children ? undefined : name()}
      aria-label={name()}
      onClick={() => {
        const text = props.text;
        void copy(text).then((ok) => {
          if (!ok) return;
          setDone(text);
          setTimeout(() => setDone(), 1500);
        });
      }}
    >
      {props.children}
      <Icon of={done() === props.text ? Check : Copy} />
    </Button>
  );
}
