import { ChevronDown, Layers, Palette, RefreshCw, Sparkles } from "lucide";
import { createEffect, createSignal, For, Loading, Show } from "solid-js";

import type { JSONValue, LibraryTemplate, QueueCapabilities } from "../../api/types.gen";
import { firstLine, recordLine } from "../../lib/record-line";
import { collate } from "../../lib/sort";
import { askAssistant, askIdeas, useChoices, useTemplates } from "../../queries/composer";
import { hasPlugin, useMe } from "../../queries/settings";
import { Spinner } from "../../ui/empty";
import { PickerHeading } from "../../ui/grouped-picker";
import { Icon } from "../../ui/icon";
import { byLabel } from "../../ui/menu-items";
import { Choice } from "../../ui/picker-chip";
import { allows } from "../gallery/template-menu";
import { composer, draft, updateDraft, type Draft } from "./draft";
import { sentPictures } from "./profile";
import { propose } from "./proposal";
import { useCurrent } from "./submit";

/** What an asked-for change sets on the draft: the settings Studio lets a change patch. */
export function applyPatch(
  patch: Record<string, JSONValue>,
  options?: { enhanced?: boolean; review?: boolean },
) {
  const set: Partial<Draft> = {};
  if (typeof patch.negative_prompt === "string") set.negative = patch.negative_prompt;
  if (typeof patch.seed === "number") set.seed = String(patch.seed);
  if (typeof patch.sampler === "string") set.sampler = patch.sampler;
  updateDraft(set);
  if (typeof patch.prompt === "string")
    propose(patch.prompt, { enhanced: options?.enhanced, review: options?.review });
}

/** What else shapes the draft's generation, for a writer: its enabled LoRAs and the pictures its model takes. */
export const draftContext = (caps: QueueCapabilities | undefined) => ({
  loras: draft()
    .loras.filter((l) => l.enabled)
    .map((l) => l.name),
  referenceIds: sentPictures(draft(), caps ?? { kind: composer.kind }),
});

/** The Library's change templates that apply to the draft: ungrouped ones, then each group, A–Z. */
export function Templates(props: { mode?: "edit" | "recreate"; pick: (id: string) => void }) {
  const styles = useTemplates("change");
  const fit = () =>
    props.mode ? byLabel((styles.data ?? []).filter((s) => allows(s, props.mode!))) : [];
  const groups = () => {
    const out = new Map<string, LibraryTemplate[]>();
    for (const s of fit()) if (s.group) out.set(s.group, [...(out.get(s.group) ?? []), s]);
    return [...out].sort(([a], [b]) => collate(a, b));
  };
  const row = (s: LibraryTemplate) => (
    <Choice
      lead={<Icon of={Palette} />}
      description={recordLine(s.description, firstLine(s.instruction))}
      onClick={() => props.pick(s.id)}
    >
      {s.name}
    </Choice>
  );
  return (
    <Show when={fit().length}>
      <PickerHeading>Templates</PickerHeading>
      <For each={fit().filter((s) => !s.group)}>{row}</For>
      <For each={groups()}>
        {([label, list]) => (
          <details class="group">
            <summary class="flex min-h-9 cursor-pointer list-none items-center gap-3 rounded-md px-3 py-2 text-sm hover:bg-default pointer-coarse:min-h-11">
              <Icon of={Layers} />
              <span class="min-w-0 flex-1 truncate">{label}</span>
              <Icon
                of={ChevronDown}
                class="shrink-0 text-muted transition-transform group-open:rotate-180"
              />
            </summary>
            <div class="pl-3">
              <For each={list}>{row}</For>
            </div>
          </details>
        )}
      </For>
    </Show>
  );
}

/** Suggested changes A–Z, loaded as the tools open, then Refresh. */
export function Suggested(props: { model: string; pick: (text: string) => void }) {
  const { current } = useCurrent();
  const [round, setRound] = createSignal(0);
  // Refresh moves away from the changes it showed.
  const [offered, setOffered] = createSignal<string[]>([]);
  // The prompt once typing pauses, so each keystroke doesn't ask the writer again.
  const [prompt, setPrompt] = createSignal(draft().prompt.trim());
  createEffect(
    () => draft().prompt.trim(),
    (text) => {
      const t = setTimeout(() => setPrompt(text), 600);
      return () => clearTimeout(t);
    },
  );
  const suggestions = useChoices(
    () => ["suggest", current()?.id, prompt(), draftContext(current()?.caps), round()],
    async () =>
      (
        (
          await askAssistant({
            action: "suggest",
            model: props.model,
            generationModel: current()?.id,
            prompt: prompt(),
            ...draftContext(current()?.caps),
            offered: offered(),
          })
        ).steps ?? []
      ).map((s) => ({ label: s.label, brief: s.brief, text: s.request })),
  );
  return (
    <>
      <PickerHeading>Suggestions</PickerHeading>
      <Loading
        fallback={
          <p class="flex items-center gap-2 px-3 py-2 text-xs text-muted">
            <Spinner />
            Thinking of changes…
          </p>
        }
      >
        <For
          each={byLabel(suggestions.data?.list ?? [])}
          fallback={<p class="px-3 py-2 text-xs text-muted">No Suggestions</p>}
        >
          {(s) => (
            <Choice lead={<Icon of={Sparkles} />} onClick={() => props.pick(s.text)}>
              <span class="block truncate">{s.label}</span>
              <Show when={s.brief}>
                <span class="block truncate text-xs text-muted">{s.brief}</span>
              </Show>
            </Choice>
          )}
        </For>
      </Loading>
      <Choice
        lead={<Icon of={RefreshCw} />}
        onClick={() => {
          setOffered(suggestions.data?.list.map((s) => s.label) ?? []);
          setRound((r) => r + 1);
        }}
      >
        Refresh
      </Choice>
    </>
  );
}

/** Prompt Ideas for an empty prompt, drawn from Taste and written for what the draft makes and its references, with Refresh. */
export function Ideas(props: { model: string; pick: (prompt: string, label: string) => void }) {
  const me = useMe();
  const { current } = useCurrent();
  const [round, setRound] = createSignal(0);
  const [offered, setOffered] = createSignal<string[]>([]);
  const on = () => hasPlugin(me, "taste") && !!props.model;
  const ideas = useChoices(
    () => ["ideas", current()?.caps.kind, draftContext(current()?.caps).referenceIds, round()],
    async () =>
      (
        (
          await askIdeas({
            model: props.model,
            generationModel: current()?.id,
            referenceIds: draftContext(current()?.caps).referenceIds,
            offered: offered(),
          })
        ).ideas ?? []
      ).map((i) => ({
        label: i.label,
        brief: i.brief,
        text: i.prompt,
      })),
    on,
  );
  // With no ideas (or Taste disabled) the section leaves the menu rather than saying so.
  return (
    <Show when={on() && (ideas.isPending || ideas.data?.list.length)}>
      <div>
        <PickerHeading>Prompt Ideas</PickerHeading>
        <Loading
          fallback={
            <p class="flex items-center gap-2 px-3 py-2 text-xs text-muted">
              <Spinner />
              Finding ideas…
            </p>
          }
        >
          <For each={byLabel(ideas.data?.list ?? [])}>
            {(i) => (
              <Choice lead={<Icon of={Sparkles} />} onClick={() => props.pick(i.text, i.label)}>
                <span class="block truncate">{i.label}</span>
                <Show when={i.brief}>
                  <span class="block truncate text-xs text-muted">{i.brief}</span>
                </Show>
              </Choice>
            )}
          </For>
        </Loading>
        <Choice
          lead={<Icon of={RefreshCw} />}
          onClick={() => {
            setOffered(ideas.data?.list.map((i) => i.label) ?? []);
            setRound((r) => r + 1);
          }}
        >
          Refresh
        </Choice>
      </div>
    </Show>
  );
}
