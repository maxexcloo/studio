import { Share, SquarePlus } from "lucide";
import { createSignal } from "solid-js";

import { Icon } from "../../ui/icon";
import { Sheet } from "../../ui/sheet";

const [open, setOpen] = createSignal(false);
export const openInstall = () => setOpen(true);

/** How to add Studio to the Home Screen; the menu offers it only outside the installed app. */
export function InstallSheet() {
  const step = "flex items-center gap-3 py-2 text-base md:text-sm";
  return (
    <Sheet open={open()} onOpenChange={setOpen} title="Install Studio">
      <p class="pb-2 text-sm text-muted">
        Installed, Studio opens full screen, keeps you signed in and can notify you when results
        finish.
      </p>
      <ol>
        <li class={step}>
          <span class="grid size-8 place-items-center rounded-full bg-default">1</span>Tap{" "}
          <Icon of={Share} class="size-5" /> Share in Safari's toolbar.
        </li>
        <li class={step}>
          <span class="grid size-8 place-items-center rounded-full bg-default">2</span>Choose{" "}
          <Icon of={SquarePlus} class="size-5" /> Add to Home Screen.
        </li>
        <li class={step}>
          <span class="grid size-8 place-items-center rounded-full bg-default">3</span>Open Studio
          from its icon.
        </li>
      </ol>
    </Sheet>
  );
}
