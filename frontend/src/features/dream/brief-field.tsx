import { Sparkles, Undo2 } from "lucide";
import { createSignal, Show } from "solid-js";

import { writeBrief } from "../../queries/dream-projects";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { TextArea } from "../../ui/text-field";
import { toast } from "../../ui/toast";

/**
 * One text of a project's brief with its AI tool: Suggest writes it from the project's name and
 * Brief, Improve rewrites what is there, in place with Undo. A reply to text changed meanwhile is dropped.
 */
export function BriefField(props: {
  field: "description" | "styles" | "avoid";
  label: string;
  name: string;
  brief: string;
  value: string;
  onChange: (value: string) => void;
  rows: number;
  placeholder: string;
}) {
  const [before, setBefore] = createSignal<string>();
  const [busy, setBusy] = createSignal(false);
  const me = useMe();
  const write = async () => {
    const sent = { name: props.name, brief: props.brief, value: props.value };
    setBusy(true);
    const text = await writeBrief(props.field, sent)
      .catch((e: Error) => void toast.error(e.message))
      .finally(() => setBusy(false));
    if (!text || props.value !== sent.value || props.name !== sent.name) return;
    setBefore(sent.value);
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
        <Show when={hasPlugin(me, "chat")}>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy() || !(props.name.trim() || props.brief.trim() || props.value.trim())}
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
        placeholder={props.placeholder}
      />
    </div>
  );
}
