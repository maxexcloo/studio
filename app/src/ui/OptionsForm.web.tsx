// Every composer option behind one chip: an anchored popover on desktop and a drawer on phones,
// in legacy's setting rows.
import { useState } from "react";
import { useWindowDimensions } from "react-native";

import { Sections } from "./Form";
import { ChipContent } from "./Menu";
import { Panel } from "./Sheet";
import type { OptionsFormProps } from "./types";
import { Button } from "./web/button";
import { Popover, PopoverContent, PopoverTrigger } from "./web/popover";

export function OptionsForm({ icon, label, sections, title }: OptionsFormProps) {
  const phone = useWindowDimensions().width < 640;
  const [open, setOpen] = useState(false);
  const chip = <Button aria-label={label} size="icon" title={label} variant="outline" />;
  if (phone)
    return (
      <>
        <Button
          aria-label={label}
          onClick={() => setOpen(true)}
          size="icon"
          title={label}
          variant="outline"
        >
          <ChipContent icon={icon} iconOnly label={label} />
        </Button>
        <Panel onClose={() => setOpen(false)} open={open} title={title}>
          <Sections sections={sections} />
        </Panel>
      </>
    );
  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger render={chip}>
        <ChipContent icon={icon} iconOnly label={label} />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="max-h-[min(70dvh,40rem)] w-[25rem] gap-0 overflow-y-auto rounded-xl p-0 shadow-lg"
        side="top"
        sideOffset={10}
      >
        <h2 className="px-4 pt-4 text-base font-semibold">{title}</h2>
        <Sections sections={sections} />
      </PopoverContent>
    </Popover>
  );
}
