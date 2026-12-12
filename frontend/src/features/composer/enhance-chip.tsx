import { Sparkles } from "lucide";
import { For, Show } from "solid-js";

import { askAssistant } from "../../queries/composer";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { useChangeWriter } from "../viewer/change";
import { Chip, Choice } from "./chip";
import { draft, updateDraft } from "./draft";
import { LEVELS, OFF, useEnhance } from "./enhance";
import { busy, previewed, propose, setBusy, stoppable } from "./proposal";
import { useCurrent } from "./submit";

/** Enhance: how Studio rewrites the prompt before it runs; Preview shows the rewrite first. */
export function EnhanceChip() {
  const me = useMe();
  return (
    <Show when={hasPlugin(me, "chat") && me.data?.access.features?.promptAssistant}>
      <Picker />
    </Show>
  );
}

function Picker() {
  const enhance = useEnhance();
  const writer = useChangeWriter();
  const { current } = useCurrent();
  const level = () => draft().enhance ?? enhance.fallback();
  const pick = (enhance: string, close: () => void) => {
    updateDraft({ enhance });
    close();
  };
  const preview = async (close: () => void) => {
    close();
    setBusy("Enhancing Prompt…");
    try {
      const out = await stoppable((signal) =>
        askAssistant(
          {
            action: "rewrite",
            model: writer()!,
            generationModel: current()?.cloud ? undefined : current()?.id,
            prompt: draft().prompt,
            templateId: level(),
            loras: draft()
              .loras.filter((l) => l.enabled)
              .map((l) => l.name),
            referenceIds: draft().references,
          },
          signal,
        ),
      );
      if (out?.text) propose(out.text.trim(), undefined, true);
    } finally {
      setBusy("");
    }
  };
  const text = () =>
    previewed() ? "Previewed" : level() === OFF ? "Enhance Off" : enhance.name(level());
  return (
    <Chip
      label="Enhance"
      floating
      icon={<Icon of={Sparkles} />}
      text={text()}
      active={level() !== OFF || previewed()}
      class="w-72"
    >
      {(close) => (
        <div>
          <For each={LEVELS}>
            {(l) => (
              <Choice on={level() === l.id} hint={l.hint} onClick={() => pick(l.id, close)}>
                {l.name}
              </Choice>
            )}
          </For>
          <Show when={enhance.others().length}>
            <p class="px-3 pt-2 text-xs text-muted">Styles</p>
            <For each={enhance.others()}>
              {(s) => (
                <Choice on={level() === s.id} hint={s.group} onClick={() => pick(s.id, close)}>
                  {s.name}
                </Choice>
              )}
            </For>
          </Show>
          <Button
            size="sm"
            variant="secondary"
            class="mt-2 w-full"
            disabled={level() === OFF || !draft().prompt.trim() || !writer() || !!busy()}
            onClick={() => void preview(close)}
          >
            Preview
          </Button>
        </div>
      )}
    </Chip>
  );
}
