import { Undo2, X } from "lucide";
import { createSignal, Show } from "solid-js";

import { Button } from "../../../ui/buttons/button";
import { Icon } from "../../../ui/marks/icon";

/** Clears a field and becomes Undo until the field changes again; an empty field has neither. */
export function FieldClear(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const [cleared, setCleared] = createSignal<{ text: string; at: string } | null>(null);
  const undo = () => {
    const c = cleared();
    return c && c.at === props.value ? c : null;
  };
  return (
    <Show
      when={undo()}
      fallback={
        <Show when={props.value}>
          <Button
            variant="secondary"
            label={`Clear ${props.label}`}
            onClick={() => {
              setCleared({ text: props.value, at: "" });
              props.onChange("");
            }}
          >
            <Icon of={X} />
          </Button>
        </Show>
      }
    >
      {(c) => (
        <Button
          variant="secondary"
          label={`Undo Clear ${props.label}`}
          onClick={() => {
            props.onChange(c().text);
            setCleared(null);
          }}
        >
          <Icon of={Undo2} />
        </Button>
      )}
    </Show>
  );
}
