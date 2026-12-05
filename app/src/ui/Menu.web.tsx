// A shadcn (Base UI) dropdown menu, 220 px wide: icons or status dots lead, a check follows the
// chosen label, and destructive items come last after a separator.
import { Check, ChevronDown } from "lucide-react";
import { type ComponentType, Fragment, type ReactNode, useState } from "react";

import { Icon } from "./Icon";
import { sections, splitActions } from "./splitActions";
import type { Action, MenuProps, Tone } from "./types";
import { Button } from "./web/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./web/dropdown-menu";
import { Submenu } from "./web/submenu";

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
      <span className={action.detail ? "shrink-0" : "min-w-0 truncate"}>{action.title}</span>
      {action.selected && <Check className="size-4 shrink-0" />}
      {action.detail && (
        <span className="ml-auto min-w-0 truncate pl-3 text-xs text-muted-foreground">
          {action.detail}
        </span>
      )}
    </>
  );
}

/** Safe items first, then a separator and the destructive ones. */
export const ordered = (actions: Action[]) => {
  const { risky, safe } = splitActions(actions);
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
  // A nested menu opens as a submenu, or shows as a titled section of this one when inline.
  const item = (action: Action, index: number) =>
    action.menu && !action.inline ? (
      <Submenu
        key={action.key}
        disabled={action.disabled}
        label={<ActionContent action={action} />}
      >
        <MenuItems actions={action.menu} Item={Item} Separator={Separator} />
      </Submenu>
    ) : action.menu ? (
      <Fragment key={action.key}>
        {index > 0 && <Separator />}
        <div className="px-2 pt-1.5 pb-1 text-xs font-medium text-muted-foreground">
          {action.title}
        </div>
        <MenuItems actions={action.menu} Item={Item} Separator={Separator} />
      </Fragment>
    ) : (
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
      {sections(safe).map((group, index) => (
        <Fragment key={group.title ?? `group-${index}`}>
          {group.title && (
            <div
              className="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground"
              role="presentation"
            >
              {group.title}
            </div>
          )}
          {group.actions.map(item)}
        </Fragment>
      ))}
      {risky.length > 0 && safe.length > 0 && <Separator />}
      {risky.map((action, index) => (
        <Fragment key={action.key}>{item(action, safe.length + index)}</Fragment>
      ))}
    </>
  );
}

/** A filter field for long menus; the menu's own type-ahead stays out of its way. */
function MenuSearch({ onChange, value }: { onChange: (text: string) => void; value: string }) {
  return (
    <input
      aria-label="Search"
      autoFocus
      className="mb-1 h-8 w-full rounded-md bg-muted px-2 text-sm outline-none placeholder:text-muted-foreground"
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== "Escape" && event.key !== "ArrowDown") event.stopPropagation();
      }}
      placeholder="Search"
      value={value}
    />
  );
}

const matching = (actions: Action[], query: string) => {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return words.length
    ? actions.filter((action) => {
        const text = `${action.title} ${action.detail ?? ""} ${action.section ?? ""}`.toLowerCase();
        return words.every((word) => text.includes(word));
      })
    : actions;
};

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

export function Menu({
  actions,
  icon,
  iconOnly,
  label,
  searchable,
  size,
  tone,
  variant = "icon",
}: MenuProps) {
  const [query, setQuery] = useState("");
  return (
    <DropdownMenu onOpenChange={(open) => !open && setQuery("")}>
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
          ) : variant === "plain" ? (
            <Button size="sm" variant="ghost" />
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
        {searchable && <MenuSearch onChange={setQuery} value={query} />}
        <MenuItems
          actions={searchable ? matching(actions, query) : actions}
          Item={DropdownMenuItem}
          Separator={DropdownMenuSeparator}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
