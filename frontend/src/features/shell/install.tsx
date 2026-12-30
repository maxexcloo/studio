import { installOpen, setInstallOpen } from "../../app/pages/sheets";
import { Sheet } from "../../ui/layers/sheet";

/** How to add Studio to the Home Screen; the menu offers it only outside the installed app. */
export function InstallSheet() {
  const step = "flex items-center gap-3 py-2 text-base md:text-sm";
  return (
    <Sheet open={installOpen()} onOpenChange={setInstallOpen} title="Install Studio">
      <p class="pb-2 text-sm text-muted">
        Opens full screen, keeps you signed in and can notify you when results finish.
      </p>
      <ol>
        <li class={step}>
          <span class="grid size-8 place-items-center rounded-full bg-default">1</span>Open the
          browser's Share or More menu.
        </li>
        <li class={step}>
          <span class="grid size-8 place-items-center rounded-full bg-default">2</span>Choose Add to
          Home Screen or Install.
        </li>
        <li class={step}>
          <span class="grid size-8 place-items-center rounded-full bg-default">3</span>Open Studio
          from its icon.
        </li>
      </ol>
    </Sheet>
  );
}
