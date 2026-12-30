import { Show } from "solid-js";

import { NamedAction } from "../../ui/bars/action-bar";
import { Icon } from "../../ui/marks/icon";
import { ContextMenu } from "../../ui/menus/context-menu";
import { Menu } from "../../ui/menus/menu";
import type { ExternalAction } from "./external-viewer";

/** One of the viewer bar's first part: a press runs it, or opens its choices, as the main viewer's create menus. */
export function BarAction(props: { action: ExternalAction; compact: boolean }) {
  const a = () => props.action;
  const Plain = () => (
    <NamedAction
      label={a().label}
      icon={<Icon of={a().icon} />}
      compact={props.compact}
      aria-pressed={a().on === undefined ? undefined : a().on ? "true" : "false"}
      data-mark
      pending={a().busy}
      onClick={() => a().run()}
    />
  );
  return (
    <Show
      when={!a().direct && a().items}
      fallback={
        <Show when={a().items} fallback={<Plain />}>
          {(items) => (
            <ContextMenu class="contents" items={() => items()()}>
              <Plain />
            </ContextMenu>
          )}
        </Show>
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
              compact={props.compact}
              menu
              data-mark
              pending={a().busy}
            />
          )}
        />
      )}
    </Show>
  );
}
