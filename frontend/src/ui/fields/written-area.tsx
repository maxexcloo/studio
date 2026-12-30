import { Sparkles, Undo2 } from "lucide";
import { createSignal, Show } from "solid-js";

import { Button } from "../buttons/button";
import { Spinner } from "../marks/empty";
import { Icon } from "../marks/icon";
import { toast } from "../notices/toast";
import { TextArea } from "./text-field";

/**
 * A text area with its AI tool: Suggest writes an empty one, Improve rewrites what is there, in
 * place with Undo. A reply to text changed meanwhile is dropped.
 */
export function WrittenArea(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  rows: number;
  placeholder: string;
  maxLength?: number;
  /** Writes the text; none while there is nothing to write with. */
  write?: () => Promise<string | undefined>;
  /** There is nothing to write from yet. */
  disabled?: boolean;
  /** Written from elsewhere meanwhile, which shows as the tool's own work does. */
  pending?: boolean;
}) {
  const [before, setBefore] = createSignal<string>();
  const [asked, setAsked] = createSignal(false);
  const busy = () => asked() || !!props.pending;
  const write = async () => {
    const sent = props.value;
    setAsked(true);
    const text = await props.write!()
      .catch((e: Error) => void toast.error(e.message))
      .finally(() => setAsked(false));
    if (!text || props.value !== sent) return;
    setBefore(sent);
    props.onChange(text);
  };
  return (
    <div class="space-y-1.5">
      <div class="flex items-center gap-1">
        <span class="label flex-1">{props.label}</span>
        <Show when={before() !== undefined}>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              props.onChange(before()!);
              setBefore(undefined);
            }}
          >
            <Icon of={Undo2} />
            Undo
          </Button>
        </Show>
        <Show when={props.write}>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy() || props.disabled}
            onClick={() => void write()}
          >
            <Show when={busy()} fallback={<Icon of={Sparkles} />}>
              <Spinner />
            </Show>
            {props.value.trim() ? "Improve" : "AI Suggest"}
          </Button>
        </Show>
      </div>
      <TextArea
        hideLabel
        label={props.label}
        value={props.value}
        onChange={props.onChange}
        rows={props.rows}
        maxLength={props.maxLength}
        placeholder={props.placeholder}
      />
    </div>
  );
}
