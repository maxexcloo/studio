// A slim title row aligned with the content column it heads, with ghost icon actions.
import { Icon } from "./Icon";
import { Menu } from "./Menu";
import type { ColumnHeaderProps } from "./types";
import { Button } from "./web/button";

export function ColumnHeader({ actions, menu, title }: ColumnHeaderProps) {
  return (
    <div className="mx-auto flex h-12 w-full max-w-190 shrink-0 items-center gap-1 px-4">
      <h1 className="min-w-0 flex-1 truncate text-base font-semibold">{title}</h1>
      {menu && <Menu {...menu} />}
      {actions.map((action) => (
        <Button
          key={action.key}
          aria-label={action.title}
          onClick={action.onPress}
          size="icon"
          title={action.title}
          variant="ghost"
        >
          {action.icon && <Icon color="currentColor" name={action.icon} size={18} />}
        </Button>
      ))}
    </div>
  );
}
