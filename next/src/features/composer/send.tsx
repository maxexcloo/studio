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
      aria-disabled={gen.reasons().length ? "true" : undefined}
      onClick={async () => {
        if (gen.reasons().length || !(await gen.run())) props.expand();
      }}
      class="button button--primary button--md button--icon-only button--brand mr-0.5 shrink-0 rounded-full"
    >
      <Icon of={sent() ? Check : ArrowUp} />
    </button>
  );
}
