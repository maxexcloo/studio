// A pushed page's bar: a round back chevron, the title, an optional search and the page's action
// and menu, in the glass header. Every page outside the four spaces is pushed, so the bar always
// says where you are.
import { router } from "expo-router";
import { ChevronLeft, Search } from "lucide-react";

import { Icon } from "./Icon";
import { Menu } from "./Menu";
import type { HeaderProps } from "./types";
import { Button } from "./web/button";
import { Input } from "./web/input";

export const stackOptions = { headerShown: false };

export function Header({ action, menu, search, title }: HeaderProps) {
  return (
    <header className="glass sticky top-0 z-30 flex h-[calc(68px+env(safe-area-inset-top))] shrink-0 items-center gap-2 border-b px-3 pt-[env(safe-area-inset-top)] sm:px-5">
      <Button
        aria-label="Back"
        className="-ml-1"
        onClick={() => (router.canGoBack() ? router.back() : router.replace("/create"))}
        size="icon"
        variant="ghost"
      >
        <ChevronLeft className="size-5" />
      </Button>
      <h1 className="min-w-0 flex-1 truncate text-lg font-semibold">{title}</h1>
      {search && (
        <label className="relative w-40 sm:w-60">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label={search.placeholder}
            className="rounded-full pl-9"
            onChange={(event) => search.onChange(event.target.value)}
            placeholder={search.placeholder}
            type="search"
            value={search.value}
          />
        </label>
      )}
      {action && (
        <Button
          aria-label={action.title}
          onClick={action.onPress}
          size="icon"
          title={action.title}
          variant="ghost"
        >
          {action.icon && <Icon color="currentColor" name={action.icon} size={18} />}
        </Button>
      )}
      {menu && <Menu {...menu} />}
    </header>
  );
}
