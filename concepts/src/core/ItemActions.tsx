import { actionProps, IconButton, Menu } from "@/kit";
import type { MediaItem } from "@/media/catalogue";

import { runItemAction, useRegistry } from "./registry";
import { useHost } from "./Spaces";

type ItemActionsProps = {
  item: MediaItem;
  /** Called when an action moves to another space, so overlays (such as the Viewer) close. */
  onLeave?: () => void;
  tone?: "media" | "plain";
};

/** The item menu: every plugin's item actions for one media item. */
export function ItemActions({ item, onLeave, tone = "media" }: ItemActionsProps) {
  const { itemActions } = useRegistry();
  const host = useHost();
  const scoped = {
    ...host,
    go: (id: string) => {
      onLeave?.();
      host.go(id);
    },
  };
  return (
    <Menu
      actions={itemActions.map((action) => ({
        destructive: action.destructive,
        icon: action.icon,
        id: action.id,
        label: action.title,
      }))}
      onAction={(id) => {
        const action = itemActions.find((candidate) => candidate.id === id);
        if (action) void runItemAction(action, item, scoped);
      }}
    >
      <IconButton {...actionProps("more")} tone={tone} />
    </Menu>
  );
}
