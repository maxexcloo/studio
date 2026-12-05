// The items of a navigation-bar or toolbar menu: safe actions, then destructive ones; a nested menu
// becomes a submenu, or a titled section when it is inline.
import { Stack } from "expo-router";

import { symbols } from "./icons";
import { splitActions } from "./splitActions";
import type { Action } from "./types";

export function ToolbarItems({ actions }: { actions: Action[] }) {
  const { risky, safe } = splitActions(actions);
  return [...safe, ...risky].map((action) =>
    action.menu ? (
      <Stack.Toolbar.Menu
        key={action.key}
        icon={action.icon && symbols[action.icon]}
        inline={action.inline}
        title={action.title}
      >
        <ToolbarItems actions={action.menu} />
      </Stack.Toolbar.Menu>
    ) : (
      <Stack.Toolbar.MenuAction
        key={action.key}
        destructive={action.destructive}
        disabled={action.disabled}
        icon={action.icon && symbols[action.icon]}
        isOn={action.selected}
        onPress={action.onPress}
        subtitle={action.detail}
      >
        {action.title}
      </Stack.Toolbar.MenuAction>
    ),
  );
}
