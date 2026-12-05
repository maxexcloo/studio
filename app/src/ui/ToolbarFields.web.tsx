// The web toolbar's density control and round search field.
import { Minus, Plus, Search } from "lucide-react";
import type { RefObject } from "react";

import type { Density, ToolbarProps } from "./types";
import { Button } from "./web/button";
import { Input } from "./web/input";
import { Slider } from "./web/slider";

export /** − slider +, where + makes tiles larger (fewer columns). */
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

export function SearchField({
  autoFocus,
  field,
  search,
}: {
  autoFocus?: boolean;
  field?: RefObject<HTMLInputElement | null>;
  search: NonNullable<ToolbarProps["search"]>;
}) {
  return (
    <label className="relative flex min-w-40 flex-1 items-center sm:max-w-96">
      <Search className="pointer-events-none absolute left-3 size-4 text-muted-foreground" />
      <Input
        aria-label={search.placeholder}
        ref={field}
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
