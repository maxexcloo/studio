import { Show } from "solid-js";

import { NamedAction } from "../../ui/action-bar";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import type { ExternalAction } from "./external-viewer";

/** One of the viewer bar's first part: a press runs it, or opens its choices, as the main viewer's create menus. */
export function BarAction(props: { action: ExternalAction; compact: boolean }) {
  const a = () => props.action;
  return (
    <Show
      when={a().items}
      fallback={
        <NamedAction
          label={a().label}
          icon={<Icon of={a().icon} />}
          iconed
          compact={props.compact}
          aria-pressed={a().on === undefined ? undefined : a().on ? "true" : "false"}
          data-mark
          disabled={a().busy}
          onClick={() => a().run()}
        />
      }
    >
      {(items) => (
        <Menu
          label={a().label}
          placement="top-start"
          items={items()()}
          trigger={(p) => (
            <NamedAction
              {...p}
              label={a().label}
              icon={<Icon of={a().icon} />}
              iconed
              compact={props.compact}
              menu
              data-mark
              disabled={a().busy}
            />
          )}
        />
      )}
    </Show>
  );
}
