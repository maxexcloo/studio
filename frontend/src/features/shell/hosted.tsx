/**
 * The app's menus, fields and questions in place of the web's own, for Studio Web (`lib/host.ts`).
 * `main.tsx` loads this before anything renders, and only inside the app.
 */
import "../../theme/host.css";
import { ChevronDown } from "lucide";
import { createSignal, onSettled, Show } from "solid-js";

import { tell } from "../../lib/host-bars";
import { desktop } from "../../lib/viewport";
import { type ConfirmProps, WebConfirm } from "../../ui/confirm";
import type { ContextMenuProps } from "../../ui/context-menu";
import { loadSymbols, openHostMenu, takeHeld, touchHeld, useHostMenu } from "../../ui/host-menu";
import { Icon } from "../../ui/icon";
import { ItemButtons, type MenuProps } from "../../ui/menu";
import { loneAction } from "../../ui/menu-items";
import { named, type SelectProps, TRIGGER } from "../../ui/select";

export { drew, hostBar, useHostCover } from "../../lib/host-bars";
export { HostShell } from "./host-shell";

// Asked for with this, so the first bars needn't wait for them after.
void loadSymbols();

/** Whether the app slides screens in and away itself. */
export const slides = () => !desktop();

/** The app signs in for itself. */
export function SignedOut() {
  onSettled(() => void tell("signedOut", {}));
  return null;
}

/** The app's own alert, but for a question holding controls, which stays the web's. */
export function HostedConfirm(props: ConfirmProps) {
  const [controls, setControls] = createSignal(false);
  return (
    <Show
      when={controls()}
      fallback={
        <Show when={props.open}>
          <Ask {...props} onControls={() => setControls(true)} />
        </Show>
      }
    >
      <WebConfirm {...props} />
    </Show>
  );
}

function Ask(props: ConfirmProps & { onControls: () => void }) {
  let words: HTMLDivElement | undefined;
  onSettled(() => {
    if (words!.querySelector("a, button, input, img, video")) return props.onControls();
    const message = [...words!.children]
      .map((el) => el.textContent?.trim())
      .filter(Boolean)
      .join("\n\n");
    void tell("ask", {
      title: props.title,
      message: message || words!.textContent!.trim(),
      action: props.action,
      danger: !!props.danger,
    }).then((yes) => {
      if (yes) props.onConfirm();
      props.onOpenChange(false);
    });
  });
  return (
    <div ref={words} hidden>
      {props.children}
    </div>
  );
}

/**
 * The area alone. A finger down says what it is on, and the app's own hold lifts that and asks for its
 * menu (`heldRows`); a right click opens the menu where it was pressed.
 */
export function HostedContextMenu(props: ContextMenuProps) {
  const id = useHostMenu(() => props.items());
  return (
    <div
      class={props.class}
      onContextMenu={(e) => {
        if (e.defaultPrevented) return;
        e.preventDefault();
        if (e.isTrusted) void openHostMenu(id, { x: e.clientX, y: e.clientY });
        else takeHeld(id);
      }}
      onPointerDown={(e) => e.pointerType !== "mouse" && e.isPrimary && touchHeld(e)}
    >
      {props.children}
    </div>
  );
}

/** The trigger alone, whose rows the app shows in a menu of its own. */
export function HostedMenu(props: MenuProps) {
  const id = useHostMenu(
    () => (typeof props.items === "function" ? props.items() : props.items),
    () => props.onOpen?.(),
  );
  return (
    <Show
      when={props.lone && loneAction(props.items)}
      fallback={props.trigger({
        "aria-haspopup": "menu",
        "data-host-menu": id,
        onClick: (e: MouseEvent) => void openHostMenu(id, e.currentTarget as Element),
      })}
    >
      {(item) =>
        typeof props.lone === "function" ? props.lone(item()) : <ItemButtons items={[item()]} />
      }
    </Show>
  );
}

/** The field alone, whose options the app shows in a menu of its own. */
export function HostedSelect(props: SelectProps) {
  const options = () => props.options.map(named);
  const chosen = () => options().find((o) => o.value === props.value)?.label;
  const id = useHostMenu(() =>
    options().map((o) => ({
      ...o,
      checked: o.value === props.value,
      onSelect: () => o.value !== props.value && props.onChange(o.value),
    })),
  );
  return (
    <div data-slot="select" class={["flex min-w-0 flex-col gap-1", props.class]}>
      <Show when={!props.hideLabel}>
        <span class="label" aria-hidden="true">
          {props.label}
        </span>
      </Show>
      <button
        type="button"
        aria-haspopup="menu"
        aria-label={`${props.label}, ${chosen() ?? ""}`}
        data-host-menu={id}
        disabled={props.disabled}
        onClick={(e) => void openHostMenu(id, e.currentTarget)}
        class={TRIGGER}
      >
        <span class="min-w-0 flex-1 truncate text-start text-base text-current md:text-sm">
          {chosen()}
        </span>
        <span class="absolute inset-y-0 end-2 my-auto flex shrink-0 items-center justify-center text-field-placeholder">
          <Icon of={ChevronDown} />
        </span>
      </button>
    </div>
  );
}
