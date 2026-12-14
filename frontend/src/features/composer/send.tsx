import { ArrowUp, Check } from "lucide";

import { Icon } from "../../ui/icon";
import { sent, useGenerate } from "./submit";

/** The compact bar's round send: generates at once when nothing blocks it, otherwise, or when it fails, opens the composer. */
export function Send(props: { expand: () => void }) {
  const gen = useGenerate();
  return (
    <button
      type="button"
      data-send
      aria-label={gen.reasons().length ? "Open the Composer" : sent() ? "Sent" : "Generate"}
      disabled={gen.pending()}
      onClick={async (e) => {
        if (e.detail > 1) return; // A double tap's second tap sends nothing more.
        if (gen.reasons().length || (await gen.run()) === false) props.expand();
      }}
      class={[
        "button button--md button--icon-only mr-0.5 shrink-0",
        gen.reasons().length ? "button--tertiary text-muted" : "button--primary button--brand",
      ]}
    >
      <Icon of={sent() ? Check : ArrowUp} />
    </button>
  );
}
