import { Layers, Sparkles } from "lucide";
import { createSignal, Show, untrack } from "solid-js";

import { undoable } from "../../lib/undo";
import { askAssistant, useAssistantModel } from "../../queries/composer";
import { useLoras, useLoraTitle, type Lora as LibraryLora } from "../../queries/library";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { PickerChip } from "../../ui/picker-chip";
import { toast } from "../../ui/toast";
import { draft, updateDraft } from "./draft";
import { LoraChoices } from "./lora-choices";
import { LoraStack, MAX } from "./lora-stack";
import { PickerColumns, PickerSwitch } from "./picker";
import { editing, useCurrent } from "./submit";

/** The LoRAs chip, shown when the model takes LoRAs: those it offers beside the stack of chosen ones. */
export function LorasChip() {
  const { current } = useCurrent();
  const all = useLoras(),
    fits = useLoras(() => current()?.id);
  // A phone's sheet shows the stack or the choices.
  const [adding, setAdding] = createSignal(false, { ownedWrite: true });
  // Until the model's LoRAs load, every chosen one counts as usable.
  const usable = (name: string) => !fits.data || fits.data.some((l) => l.name === name);
  const shown = () => draft().loras.filter((l) => usable(l.name));
  const on = () => shown().filter((l) => l.enabled).length;
  // Radiance sizes a model's LoRA slot to one rank and trims a stack that adds up to more.
  // The LoRAs the model's card adds to every request share the slot with the chosen ones.
  const rank = () => {
    const chosen = draft()
      .loras.filter((l) => l.enabled)
      .map((l) => l.name);
    return [...new Set([...(current()?.caps.defaultLoras ?? []), ...chosen])].reduce(
      (sum, name) => sum + (fits.data?.find((f) => f.name === name)?.rank ?? 0),
      0,
    );
  };
  const trimmed = () => {
    const most = current()?.caps.loraRank;
    return most && on() && rank() > most
      ? "Too many LoRAs for this model at full strength. Each may look weaker."
      : undefined;
  };
  return (
    <PickerChip
      label="LoRAs"
      panel
      icon={<Icon of={Layers} />}
      active={!!on()}
      text={shown().length ? `LoRAs · ${on()}` : "LoRAs"}
      wide
      actions={
        <PickerSwitch
          adding={adding()}
          onChange={setAdding}
          noun="LoRAs"
          title="Stack"
          count={shown().length}
        />
      }
    >
      {() => {
        setAdding(untrack(() => !shown().length));
        return (
          <Picker
            all={all.data ?? []}
            loading={all.isPending}
            usable={usable}
            warning={trimmed()}
            adding={adding()}
            onAdding={setAdding}
          />
        );
      }}
    </PickerChip>
  );
}

function Picker(props: {
  all: LibraryLora[];
  loading: boolean;
  usable: (name: string) => boolean;
  warning?: string;
  adding: boolean;
  onAdding: (adding: boolean) => void;
}) {
  const { current } = useCurrent();
  const me = useMe();
  const model = useAssistantModel();
  const titleOf = useLoraTitle();
  const [finding, setFinding] = createSignal(false);
  const stack = () => draft().loras;
  const chosen = (name: string) => stack().some((s) => s.name === name);
  const enabled = () => stack().filter((l) => l.enabled && props.usable(l.name)).length;
  // The stacked LoRA the next choice takes the place of, keeping its strength and switch.
  const [replace, setReplace] = createSignal<string>();
  const replacing = () => stack().find((s) => s.name === replace());
  const toggle = (l: LibraryLora) => {
    const from = replacing();
    if (from) {
      setReplace(undefined);
      props.onAdding(false);
      if (!chosen(l.name))
        updateDraft({
          loras: stack().map((s) =>
            s.name === from.name ? { ...s, name: l.name, triggers: l.triggers } : s,
          ),
        });
      return;
    }
    updateDraft({
      loras: chosen(l.name)
        ? stack().filter((s) => s.name !== l.name)
        : [
            ...stack(),
            { name: l.name, strength: l.strength, enabled: enabled() < MAX, triggers: l.triggers },
          ],
    });
  };
  const suggest = async () => {
    const prompt = draft().prompt.trim();
    setFinding(true);
    try {
      const { loras = [] } = await askAssistant({
        action: "loras",
        generationModel: current()?.id,
        model: model(),
        prompt,
        referenceIds: editing(draft(), current()) ? draft().references : undefined,
      });
      const before = stack();
      const added = (loras ?? [])
        .filter((p) => props.usable(p.name) && !before.some((s) => s.name === p.name))
        .slice(0, Math.max(0, MAX - enabled()));
      if (!added.length) return void toast("No new LoRAs fit this prompt.");
      updateDraft({
        loras: [
          ...before,
          ...added.map((p) => ({ name: p.name, strength: p.strength, enabled: true })),
        ],
      });
      undoable(added.length === 1 ? "LoRA added" : "LoRAs added", () =>
        updateDraft({ loras: before }),
      );
    } finally {
      setFinding(false);
    }
  };
  return (
    <PickerColumns
      adding={props.adding}
      even
      choices={
        <LoraChoices
          all={props.all}
          loading={props.loading}
          usable={props.usable}
          chosen={chosen}
          onPick={toggle}
          action={
            <Show when={hasPlugin(me, "chat") && model() && draft().prompt.trim()}>
              <Button
                variant="ghost"
                label="Suggest LoRAs"
                disabled={finding()}
                onClick={() => void suggest()}
              >
                <Show when={finding()} fallback={<Icon of={Sparkles} />}>
                  <Spinner />
                </Show>
              </Button>
            </Show>
          }
        />
      }
      chosen={
        <LoraStack
          all={props.all}
          usable={props.usable}
          titleOf={titleOf}
          warning={props.warning}
          replace={replacing()?.name}
          onReplace={(name) => {
            const arm = name !== replace();
            setReplace(arm ? name : undefined);
            props.onAdding(arm);
          }}
        />
      }
    />
  );
}
