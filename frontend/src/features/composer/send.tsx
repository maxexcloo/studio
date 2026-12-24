import { ArrowUp, Check } from "lucide";

import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { sent, useGenerate } from "./submit";

/** The compact bar's round send: generates at once when nothing blocks it, otherwise, or when it fails, opens the composer. */
export function Send(props: { expand: () => void }) {
  const gen = useGenerate();
  return (
    <Button
      data-send
      variant={gen.reasons().length ? "tertiary" : "primary"}
      label={gen.reasons().length ? "Open the Composer" : sent() ? "Sent" : "Generate"}
      disabled={gen.pending()}
      onClick={(e: MouseEvent) => {
        if (e.detail > 1) return; // A double tap's second tap sends nothing more.
        if (gen.reasons().length) props.expand();
        else void gen.run().then((ok) => ok === false && props.expand());
      }}
      class="mr-0.5 shrink-0"
      tone={gen.reasons().length ? "muted" : undefined}
    >
      <Icon of={sent() ? Check : ArrowUp} class={{ pop: sent() }} />
    </Button>
  );
}
