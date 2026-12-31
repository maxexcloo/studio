import { Layers, Sparkles } from "lucide";
import { createSignal, Show, untrack } from "solid-js";

import { loraStrength } from "../../../data/models/models";
import { useMe } from "../../../queries/account/settings";
import { reportError } from "../../../queries/client/client";
import { useLoras, useLoraTitle, type Lora as LibraryLora } from "../../../queries/library/library";
import { askAssistant, useAssistantModel } from "../../../queries/models/assistant";
import { Button } from "../../../ui/buttons/button";
import { Icon } from "../../../ui/marks/icon";
import { toast } from "../../../ui/notices/toast";
import { undoable } from "../../../ui/notices/undo";
import { PickerChip } from "../../../ui/pickers/picker-chip";
import { PickerColumns, PickerSwitch } from "../../../ui/pickers/picker-columns";
import { editing, useCurrent } from "../draft/current";
import { changeDraft, composer, draft, MAX_LORAS, updateDraft } from "../draft/draft";
import { Recipes } from "../settings/recipes";
import { LoraChoices } from "./lora-choices";
import { LoraStack } from "./lora-stack";

/** Appends a LoRA to the draft's stack with its Library strength and triggers, enabling it while room allows. */
export function addLoraToDraft(
  pick: { name: string; strength?: number; triggers?: string[] },
  compatible: LibraryLora[],
  usable: (name: string) => boolean = (name) => compatible.some((l) => l.name === name),
) {
  const before = draft().loras;
  if (before.some((s) => s.name === pick.name)) return false;
  const info = compatible.find((l) => l.name === pick.name);
  const enabled = before.filter((l) => l.enabled && usable(l.name)).length;
  updateDraft({
    loras: [
      ...before,
      {
        name: pick.name,
        strength: pick.strength ?? loraStrength(info),
        enabled: enabled < MAX_LORAS,
        triggers: pick.triggers ?? info?.triggers,
      },
    ],
  });
  return true;
}

/** The LoRAs chip, shown when the model takes LoRAs: those it offers beside the stack of chosen ones. */
export function LorasChip() {
  const { current } = useCurrent();
  const fits = useLoras(
    () => current()?.id,
    () => draft().loras.length > 0,
  );
  // A phone's sheet shows the stack or the choices.
  const [adding, setAdding] = createSignal(false, { ownedWrite: true });
  // Until the model's LoRAs load, every chosen one counts as usable.
  const usable = (name: string) =>
    !draft().loras.length || !fits.data || fits.data.some((l) => l.name === name);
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
      {(close) => {
        setAdding(untrack(() => !shown().length));
        return (
          <Picker warning={trimmed()} adding={adding()} onAdding={setAdding} onClose={close} />
        );
      }}
    </PickerChip>
  );
}

function Picker(props: {
  warning?: string;
  adding: boolean;
  onAdding: (adding: boolean) => void;
  onClose: () => void;
}) {
  const { current } = useCurrent();
  const all = useLoras(),
    fits = useLoras(() => current()?.id);
  const usable = (name: string) => !fits.data || fits.data.some((l) => l.name === name);
  const me = useMe();
  const model = useAssistantModel();
  const titleOf = useLoraTitle();
  const [finding, setFinding] = createSignal(false);
  const stack = () => draft().loras;
  const chosen = (name: string) => stack().some((s) => s.name === name);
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
    if (chosen(l.name)) updateDraft({ loras: stack().filter((s) => s.name !== l.name) });
    else addLoraToDraft(l, fits.data ?? all.data ?? [], usable);
  };
  const suggest = async () => {
    const prompt = draft().prompt.trim(),
      // What the model asked for takes, as another output's may be open by the answer.
      { kind } = composer,
      library = fits.data ?? all.data ?? [],
      fitting = fits.data;
    const runs = (name: string) => !fitting || fitting.some((l) => l.name === name);
    setFinding(true);
    try {
      const { loras = [] } = await askAssistant({
        action: "loras",
        generationModel: current()?.id,
        model: model(),
        prompt,
        referenceIds: editing(draft(), current()) ? draft().references : undefined,
        sourceId: draft().parentId,
      });
      const before = composer[kind].loras;
      const on = before.filter((l) => l.enabled && runs(l.name)).length;
      const added = (loras ?? [])
        .filter((p) => runs(p.name) && !before.some((s) => s.name === p.name))
        .slice(0, Math.max(0, MAX_LORAS - on));
      if (!added.length) return void toast("No new LoRAs fit this prompt.");
      const chosen = added.map((p) => ({
        name: p.name,
        strength: p.strength,
        enabled: true,
        triggers: library.find((l) => l.name === p.name)?.triggers,
      }));
      undoable(
        added.length === 1 ? "LoRA added" : "LoRAs added",
        changeDraft({ loras: [...before, ...chosen] }, kind),
      );
    } catch (e) {
      reportError(e);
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
          all={all.data ?? []}
          loading={all.isPending}
          usable={usable}
          chosen={chosen}
          onPick={toggle}
          action={
            <>
              <Recipes onDone={props.onClose} onApplied={() => props.onAdding(false)} />
              <Show
                when={me.data?.access.features?.promptAssistant && model() && draft().prompt.trim()}
              >
                <Button
                  variant="ghost"
                  label="Suggest LoRAs"
                  pending={finding()}
                  onClick={() => void suggest()}
                >
                  <Icon of={Sparkles} />
                </Button>
              </Show>
            </>
          }
        />
      }
      chosen={
        <LoraStack
          all={all.data ?? []}
          usable={usable}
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
