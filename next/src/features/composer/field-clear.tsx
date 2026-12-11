import { Undo2, X } from "lucide";
import { createSignal, Show } from "solid-js";

import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";

/** Clears a field and becomes Undo until the field changes again. */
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
        <Button
          size="sm"
          variant="ghost"
          label={`Clear ${props.label}`}
          disabled={!props.value}
          onClick={() => {
            setCleared({ text: props.value, at: "" });
            props.onChange("");
          }}
        >
          <Icon of={X} />
        </Button>
      }
    >
      {(c) => (
        <Button
          size="sm"
          variant="ghost"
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
