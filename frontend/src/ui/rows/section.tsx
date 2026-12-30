import type { JSX } from "@solidjs/web";

import { Button } from "../buttons/button";

/** A popup's titled stretch, as a filter's chips, its title over any quiet headings within it; elsewhere a `Group`, or this over cards that each stand alone, with any action on them all. */
export const Section = (props: { title: string; action?: JSX.Element; children: JSX.Element }) => (
  <section class="space-y-2">
    <div class="flex items-center justify-between gap-2">
      <h3 class="text-sm font-medium">{props.title}</h3>
      {props.action}
    </div>
    {props.children}
  </section>
);

/** Puts a popup's settings back to the model's own, from its title row; greyed while nothing differs. */
export const UseDefault = (props: { onClick: () => void; disabled?: boolean }) => (
  <Button
    size="sm"
    variant="ghost"
    class="-mr-2"
    tone="muted"
    disabled={props.disabled}
    onClick={() => props.onClick()}
  >
    Use Default
  </Button>
);
