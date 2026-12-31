import { ArrowUp } from "lucide";

import { Button } from "../../../ui/buttons/button";
import { Icon } from "../../../ui/marks/icon";
import { sent, useGenerate } from "./submit";

/** The compact bar's round send: generates at once when nothing blocks it, otherwise, or when it fails or has a prompt to check, opens the composer. */
export function Send(props: { expand: () => void }) {
  const gen = useGenerate();
  return (
    <Button
      data-send
      variant={gen.reasons().length ? "tertiary" : "primary"}
      label={
        gen.reasons().length ? "Open the Composer" : gen.checks() ? "Check Prompt" : "Generate"
      }
      disabled={gen.pending() || sent()}
      onClick={(e: MouseEvent) => {
        if (e.detail > 1) return; // A double tap's second tap sends nothing more.
        if (gen.reasons().length) props.expand();
        else void gen.run().then((ok) => ok === false && props.expand());
      }}
      class="mr-0.5 shrink-0"
      tone={gen.reasons().length ? "muted" : undefined}
    >
      <Icon of={ArrowUp} />
    </Button>
  );
}
