// A shadcn (Base UI) dropdown menu, 220 px wide: icons or status dots lead, a check follows the
// chosen label, and destructive items come last after a separator.
import { Check, ChevronDown } from "lucide-react";
import { type ComponentType, Fragment, type ReactNode } from "react";

import { Icon } from "./Icon";
import type { Action, MenuProps, Tone } from "./types";
import { Button } from "./web/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./web/dropdown-menu";

const DOTS = { bad: "bg-bad", ok: "bg-ok", warn: "bg-warn" } as const;
export const Dot = ({ tone }: { tone?: Tone }) =>
  tone ? <span aria-hidden className={`size-2 shrink-0 rounded-full ${DOTS[tone]}`} /> : null;

export function ActionContent({ action }: { action: Action }) {
  return (
    <>
      {action.tone ? (
        <Dot tone={action.tone} />
      ) : (
        action.icon && <Icon color="currentColor" name={action.icon} size={16} />
      )}
      <span className="min-w-0 truncate">{action.title}</span>
      {action.selected && <Check className="size-4 shrink-0" />}
      {action.detail && (
        <span className="ml-auto shrink-0 pl-3 text-xs text-muted-foreground">{action.detail}</span>
      )}
    </>
  );
}

/** Safe items first, then a separator and the destructive ones. */
export const ordered = (actions: Action[]) => {
  const safe = actions.filter((action) => !action.destructive);
  const risky = actions.filter((action) => action.destructive);
  return { risky, safe };
};

export function MenuItems({
  actions,
  Item,
  Separator,
}: {
  actions: Action[];
  Item: ComponentType<{
    children: ReactNode;
    disabled?: boolean;
    onClick: () => void;
    variant: "default" | "destructive";
  }>;
  Separator: ComponentType;
}) {
  const { risky, safe } = ordered(actions);
  const item = (action: Action) => (
    <Item
      key={action.key}
      disabled={action.disabled}
      onClick={action.onPress}
      variant={action.destructive ? "destructive" : "default"}
    >
      <ActionContent action={action} />
    </Item>
  );
  return (
    <>
      {safe.map(item)}
      {risky.length > 0 && safe.length > 0 && <Separator />}
      {risky.map((action) => (
        <Fragment key={action.key}>{item(action)}</Fragment>
      ))}
    </>
  );
}

/** The trigger look shared by menu chips and the options chip. */
export function ChipContent({
  icon,
  iconOnly,
  label,
  tone,
}: Pick<MenuProps, "icon" | "iconOnly" | "label" | "tone">) {
  return (
    <>
      {tone ? <Dot tone={tone} /> : icon && <Icon color="currentColor" name={icon} size={16} />}
      {!iconOnly && <span className="truncate">{label}</span>}
    </>
  );
}

export function Menu({ actions, icon, iconOnly, label, size, tone, variant = "icon" }: MenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          variant === "icon" ? (
            <Button
              aria-label={label}
              size={size === "lg" ? "icon-lg" : "icon"}
              title={label}
              variant="ghost"
            />
          ) : variant === "chip" ? (
            <Button
              aria-label={iconOnly ? label : undefined}
              className={iconOnly ? undefined : "max-w-64"}
              size={iconOnly ? "icon" : "sm"}
              title={iconOnly ? label : undefined}
              variant="outline"
            />
          ) : (
            <Button />
          )
        }
      >
        {variant === "icon" ? (
          <Icon color="currentColor" name={icon ?? "more"} size={size === "lg" ? 20 : 18} />
        ) : (
          <>
            <ChipContent icon={icon} iconOnly={iconOnly} label={label} tone={tone} />
            {!iconOnly && <ChevronDown className="size-3.5 opacity-70" />}
          </>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={variant === "icon" ? "end" : "start"}
        className="max-h-96 w-auto max-w-80 min-w-55"
        sideOffset={8}
      >
        <MenuItems actions={actions} Item={DropdownMenuItem} Separator={DropdownMenuSeparator} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
