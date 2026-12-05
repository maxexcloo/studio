import { Tabs } from "@base-ui/react/tabs";
import { cn } from "cn";
import type { ReactNode } from "react";

// Legacy's pill: a hairline ring on the raised surface, with the chosen segment's amber tint
// sliding under the labels. The space switcher and every one-of-a-few choice use it.
function Segmented({
  children,
  className,
  label,
  onValueChange,
  value,
}: {
  children: ReactNode;
  className?: string;
  label: string;
  onValueChange: (value: string) => void;
  value: string | null;
}) {
  return (
    <Tabs.Root onValueChange={(next) => next !== null && onValueChange(String(next))} value={value}>
      <Tabs.List
        aria-label={label}
        className={cn(
          "relative isolate inline-flex items-center rounded-full bg-popover p-1 ring-1 ring-border max-sm:p-0.5",
          className,
        )}
      >
        {children}
        <Tabs.Indicator className="absolute top-(--active-tab-top) left-(--active-tab-left) -z-10 h-(--active-tab-height) w-(--active-tab-width) rounded-full bg-accent transition-[left,width] duration-160 ease-out" />
      </Tabs.List>
    </Tabs.Root>
  );
}

function Segment({
  className,
  compact,
  ...props
}: React.ComponentProps<typeof Tabs.Tab> & { compact?: boolean }) {
  return (
    <Tabs.Tab
      className={cn(
        "relative inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-full px-3 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-active:text-accent-foreground [&_svg]:size-4 [&_svg]:shrink-0",
        // The deep amber tint barely reads in dark, so an icon-only active segment turns amber.
        compact &&
          "size-8 px-0 pointer-coarse:size-11 pointer-coarse:[&_svg]:size-5 dark:data-active:text-primary",
        className,
      )}
      {...props}
    />
  );
}

export { Segment, Segmented };
