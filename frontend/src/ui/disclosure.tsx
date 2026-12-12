import { Collapsible } from "@kobalte/core/collapsible";
import type { JSX } from "@solidjs/web";
import { ChevronDown } from "lucide";
import { createSignal } from "solid-js";

import { Icon } from "./icon";
import { dataTrue } from "./state";

/** HeroUI's disclosure on Kobalte's collapsible. */
export function Disclosure(props: { title: string; children: JSX.Element; class?: string }) {
  const [open, setOpen] = createSignal(false);
  return (
    <Collapsible open={open()} onOpenChange={setOpen} class={["disclosure", props.class]}>
      <Collapsible.Trigger class="disclosure__trigger flex min-h-11 w-full items-center text-base md:min-h-10 md:text-sm">
        {props.title}
        <span data-expanded={dataTrue(open())} class="disclosure__indicator text-muted">
          <Icon of={ChevronDown} />
        </span>
      </Collapsible.Trigger>
      <Collapsible.Content data-expanded={dataTrue(open())} class="disclosure__content">
        {props.children}
      </Collapsible.Content>
    </Collapsible>
  );
}
