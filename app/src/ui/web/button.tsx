import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";

// Legacy's buttons: fully round, 32 px in bars on desktop and 44 px on touch, amber primary with a
// black label, hairline outlines and glass circles over media.
const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-full border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-[background-color,color,box-shadow,opacity] duration-150 outline-none select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        // Dimmed amber reads as a live control in dark, so a disabled primary turns muted there.
        default:
          "bg-primary text-primary-foreground hover:bg-[#e59b09] disabled:opacity-40 dark:disabled:bg-muted dark:disabled:text-muted-foreground dark:disabled:opacity-100",
        outline:
          "border-border bg-card text-foreground hover:bg-muted aria-expanded:bg-muted aria-pressed:bg-accent aria-pressed:text-accent-foreground",
        secondary: "bg-secondary text-secondary-foreground hover:bg-muted",
        ghost:
          "text-foreground hover:bg-muted aria-expanded:bg-muted aria-pressed:bg-accent aria-pressed:text-accent-foreground aria-[current=page]:bg-accent aria-[current=page]:text-accent-foreground",
        destructive: "bg-destructive-tint text-destructive hover:brightness-95",
        success: "bg-success-fill text-black hover:brightness-95",
        tinted: "bg-accent text-primary hover:brightness-110 dark:hover:brightness-125",
        glass:
          "glass text-foreground shadow-xs ring-1 ring-border hover:bg-popover aria-pressed:text-foreground",
        link: "text-foreground underline-offset-4 hover:underline",
      },
      size: {
        default: "h-9 gap-1.5 px-4 pointer-coarse:h-11",
        sm: "h-8 gap-1.5 px-3 pointer-coarse:h-11 pointer-coarse:px-4",
        xs: "h-6 gap-1 rounded-sm px-2 text-xs",
        lg: "h-11 gap-2 px-5 text-base",
        icon: "size-8 pointer-coarse:size-11",
        "icon-sm": "size-8",
        "icon-lg": "size-11 [&_svg:not([class*='size-'])]:size-5",
        "icon-xl": "size-16 [&_svg:not([class*='size-'])]:size-7",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Button({
  className,
  variant = "default",
  size = "default",
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
