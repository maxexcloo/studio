// Legacy's gallery toolbar: a glass band under the header with a quiet view select, a round search,
// a Filter pill, the count, density and named actions. On phones every item but the view select is
// a 44 px icon circle and search opens in place. Selecting swaps the band for a selection bar.
import { ChevronDown, Minus, Plus, Search, X } from "lucide-react";
import { type ReactElement, type ReactNode, useState } from "react";

import { Icon } from "./Icon";
import { ChipContent, MenuItems } from "./Menu";
import type { Action, Density, MenuProps, SegmentedProps, ToolbarProps } from "./types";
import { usePhone } from "./useWide";
import { Button } from "./web/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./web/dropdown-menu";
import { Input } from "./web/input";
import { Slider } from "./web/slider";

const Band = ({ children }: { children: ReactNode }) => (
  <div className="glass relative z-20 flex h-16 shrink-0 items-center gap-2 border-b px-3 sm:px-5">
    {children}
  </div>
);

function Dropdown({
  actions,
  children,
  trigger,
}: {
  actions: Action[];
  children: ReactNode;
  trigger: ReactElement;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={trigger}>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-55" sideOffset={8}>
        <MenuItems actions={actions} Item={DropdownMenuItem} Separator={DropdownMenuSeparator} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Legacy's view select: a ghost button naming the view, with a chevron because it opens a picker. */
function ViewSelect({
  extra = [],
  label,
  onChange,
  options,
  value,
}: SegmentedProps & { extra?: Action[] }) {
  const chosen = options.find((option) => option.value === value);
  const choices = options.map((option) => ({
    icon: option.icon,
    key: option.value,
    onPress: () => onChange(option.value),
    selected: option.value === value,
    title: option.label,
  }));
  // Choices first, then a divider before the actions that save or change views.
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button aria-label={label} size="sm" variant="ghost" />}>
        <span className="text-base font-semibold">{chosen?.label ?? label}</span>
        <ChevronDown className="size-4 opacity-70" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-55" sideOffset={8}>
        <MenuItems actions={choices} Item={DropdownMenuItem} Separator={DropdownMenuSeparator} />
        {extra.length > 0 && <DropdownMenuSeparator />}
        <MenuItems actions={extra} Item={DropdownMenuItem} Separator={DropdownMenuSeparator} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The Filter pill: no chevron, as legacy's. */
function Filter({ actions, icon, label, phone }: MenuProps & { phone: boolean }) {
  return (
    <Dropdown
      actions={actions}
      trigger={
        <Button
          aria-label={phone ? label : undefined}
          size={phone ? "icon" : "sm"}
          title={phone ? label : undefined}
          variant="outline"
        />
      }
    >
      <ChipContent icon={icon} iconOnly={phone} label={label} />
    </Dropdown>
  );
}

function Named({ action, phone }: { action: Action; phone: boolean }) {
  return (
    <Button
      aria-label={phone ? action.title : undefined}
      aria-pressed={action.selected}
      className={action.destructive ? "text-destructive" : undefined}
      disabled={action.disabled}
      onClick={action.onPress}
      size={phone ? "icon" : "sm"}
      title={action.title}
      variant="outline"
    >
      {action.icon && <Icon color="currentColor" name={action.icon} size={16} />}
      {!phone && action.title}
    </Button>
  );
}

/** − slider +, where + makes tiles larger (fewer columns). */
function DensityControl({ max, min, onChange, value }: Density) {
  return (
    <div className="flex items-center gap-1">
      <Button
        aria-label="Smaller"
        onClick={() => onChange(Math.min(max, value + 1))}
        size="icon-sm"
        variant="ghost"
      >
        <Minus />
      </Button>
      <div className="w-24 px-1">
        <Slider
          aria-label="Density"
          max={max}
          min={min}
          onValueChange={(next) =>
            onChange(max + min - (Array.isArray(next) ? next[0]! : (next as number)))
          }
          step={1}
          value={max + min - value}
        />
      </div>
      <Button
        aria-label="Larger"
        onClick={() => onChange(Math.max(min, value - 1))}
        size="icon-sm"
        variant="ghost"
      >
        <Plus />
      </Button>
    </div>
  );
}

/** A named menu, such as Import: an outline pill with a chevron because it opens a picker. */
function NamedMenu({
  actions,
  disabled,
  icon,
  label,
  phone,
}: MenuProps & { disabled?: boolean; phone: boolean }) {
  return (
    <Dropdown
      actions={actions}
      trigger={
        <Button
          aria-label={phone ? label : undefined}
          disabled={disabled}
          size={phone ? "icon" : "sm"}
          variant="outline"
        />
      }
    >
      {icon && <Icon color="currentColor" name={icon} size={16} />}
      {!phone && label}
      {!phone && <ChevronDown className="size-3.5 opacity-70" />}
    </Dropdown>
  );
}

export function Toolbar({
  actions = [],
  count,
  density,
  filter,
  menus = [],
  search,
  segmented,
  selection,
  title,
  viewActions,
}: ToolbarProps) {
  const phone = usePhone();
  const [searching, setSearching] = useState(false);

  if (selection)
    return (
      <Band>
        <Button aria-label="Cancel" onClick={selection.onCancel} size="icon" variant="ghost">
          <X />
        </Button>
        <span className="text-sm font-medium tabular-nums">{selection.count} Selected</span>
        <div className="flex-1" />
        {selection.actions.map((action) =>
          action.menu ? (
            <NamedMenu
              key={action.key}
              actions={action.menu}
              disabled={action.disabled}
              icon={action.icon}
              label={action.title}
              phone={phone}
            />
          ) : (
            <Named
              key={action.key}
              action={{ ...action, disabled: action.disabled ?? selection.count === 0 }}
              phone={phone}
            />
          ),
        )}
      </Band>
    );

  if (phone && searching && search)
    return (
      <Band>
        <SearchField autoFocus search={search} />
        <Button
          onClick={() => {
            search.onChange("");
            setSearching(false);
          }}
          size="sm"
          variant="ghost"
        >
          Cancel
        </Button>
      </Band>
    );

  return (
    <Band>
      {title && <h1 className="min-w-0 truncate text-base font-semibold">{title}</h1>}
      {segmented && <ViewSelect {...segmented} extra={viewActions} />}
      {search &&
        (phone ? (
          <Button
            aria-label="Search"
            onClick={() => setSearching(true)}
            size="icon"
            variant="outline"
          >
            <Search />
          </Button>
        ) : (
          <SearchField search={search} />
        ))}
      {filter && <Filter {...filter} phone={phone} />}
      {count && !phone && (
        <span className="text-sm whitespace-nowrap text-muted-foreground tabular-nums">
          {count}
        </span>
      )}
      <div className="flex-1" />
      {density && !phone && <DensityControl {...density} />}
      {menus.map((menu) => (
        <NamedMenu key={menu.label} {...menu} phone={phone} />
      ))}
      {actions.map((action) => (
        <Named key={action.key} action={action} phone={phone} />
      ))}
    </Band>
  );
}

function SearchField({
  autoFocus,
  search,
}: {
  autoFocus?: boolean;
  search: NonNullable<ToolbarProps["search"]>;
}) {
  return (
    <label className="relative flex min-w-40 flex-1 items-center sm:max-w-96">
      <Search className="pointer-events-none absolute left-3 size-4 text-muted-foreground" />
      <Input
        aria-label={search.placeholder}
        autoFocus={autoFocus}
        className="rounded-full pl-9"
        onChange={(event) => search.onChange(event.target.value)}
        placeholder={search.placeholder}
        type="search"
        value={search.value}
      />
    </label>
  );
}
