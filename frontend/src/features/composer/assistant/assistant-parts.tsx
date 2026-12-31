import { ChevronDown, Layers, Palette, RefreshCw, Sparkles } from "lucide";
import { createEffect, createSignal, For, Loading, Show } from "solid-js";

import type { AssistantInputInput, LibraryTemplate, CapabilitySet } from "../../../api/types.gen";
import {
  allows,
  looseTemplates,
  templateFolders,
  templateLine,
} from "../../../app/library/template-menu";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { reportError } from "../../../queries/client/client";
import { useTemplates } from "../../../queries/library/library";
import { askAssistant } from "../../../queries/models/assistant";
import type { MediaModel } from "../../../queries/models/models";
import { Spinner } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import { byLabel } from "../../../ui/menus/menu-items";
import { PickerHeading } from "../../../ui/pickers/grouped-picker";
import { Choice } from "../../../ui/pickers/picker-chip";
import { sentPictures } from "../../models/profile";
import { useCurrent } from "../draft/current";
import { composer, draft, type Kind } from "../draft/draft";
import { setBusy, stoppable } from "../prompt/proposal";
import { askIdeas, type PromptChoice, useChoices } from "./queries";

/** What else shapes the draft's generation, for a writer: its enabled LoRAs, the pictures its model takes and the item it came from. */
export const draftContext = (caps: CapabilitySet | undefined) => ({
  loras: draft()
    .loras.filter((l) => l.enabled)
    .map((l) => l.name),
  referenceIds: sentPictures(draft(), caps ?? { kind: composer.kind }),
  sourceId: draft().parentId,
});

/** A request to the assistant about the draft as it stands, for the model it runs on. */
export const draftInput = (
  action: string,
  model: string,
  current: MediaModel | undefined,
  extra: Partial<AssistantInputInput> = {},
): AssistantInputInput => ({
  action,
  model,
  generationModel: current?.id,
  prompt: draft().prompt,
  ...draftContext(current?.caps),
  ...extra,
});

/** Whether a change to the draft edits the pictures it sends or recreates; neither for a video. */
export const changeMode = (current: MediaModel | undefined) =>
  current?.caps.kind === "video"
    ? undefined
    : draftContext(current?.caps).referenceIds.length
      ? "edit"
      : "recreate";

/**
 * Asks the assistant while the composer says `status`, which Stop Assistance ends, then hands on its
 * answer and the output it was asked for, which may no longer be the one being composed.
 */
export async function assist(
  status: string,
  body: AssistantInputInput,
  done: (out: Awaited<ReturnType<typeof askAssistant>>, kind: Kind) => void,
) {
  const { kind } = composer;
  setBusy(status);
  try {
    const out = await stoppable((signal) => askAssistant(body, signal));
    if (out) done(out, kind);
  } catch (e) {
    reportError(e);
  } finally {
    setBusy("");
  }
}

/** Asks for a change to the draft's prompt. */
export const askChange = (
  model: string,
  current: MediaModel | undefined,
  ask: { change?: string; templateId?: string },
  done: Parameters<typeof assist>[2],
) => {
  const mode = changeMode(current);
  return assist(
    "Changing Prompt…",
    draftInput("ask-change", model, current, { ...ask, ...(mode && { mode }) }),
    done,
  );
};

/** The Library's change templates that apply to the draft, in their folders. */
export function Templates(props: {
  mode?: "edit" | "recreate";
  pick: (id: string, name: string) => void;
}) {
  const styles = useTemplates("change");
  const offered = () =>
    props.mode ? (styles.data ?? []).filter((s) => allows(s, props.mode!)) : [];
  const loose = () => looseTemplates(offered()),
    folders = () => templateFolders(offered());
  const row = (s: () => LibraryTemplate) => (
    <Choice
      lead={<Icon of={Palette} />}
      description={templateLine(s())}
      onClick={() => props.pick(s().id, s().name)}
    >
      {s().name}
    </Choice>
  );
  return (
    <Show when={offered().length}>
      <PickerHeading>Templates</PickerHeading>
      <For each={folders()} keyed={(f) => f.label}>
        {(folder) => (
          <details class="group">
            <summary class="flex min-h-9 cursor-pointer list-none items-center gap-3 rounded-md px-3 py-2 text-sm hover:bg-default pointer-coarse:min-h-11">
              <Icon of={Layers} />
              <span class="min-w-0 flex-1 truncate">{folder().label}</span>
              <Icon
                of={ChevronDown}
                class="shrink-0 text-muted transition-transform group-open:rotate-180"
              />
            </summary>
            <div class="pl-3">
              <For each={folder().list} keyed={(s) => s.id}>
                {row}
              </For>
            </div>
          </details>
        )}
      </For>
      <For each={loose()} keyed={(s) => s.id}>
        {row}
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
      <hr class="my-1 border-separator" />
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
export function Ideas(props: { model: string; pick: (idea: PromptChoice) => void }) {
  const me = useMe();
  const { current } = useCurrent();
  const [round, setRound] = createSignal(0);
  const [offered, setOffered] = createSignal<string[]>([]);
  const on = () => hasPlugin(me, "taste") && !!props.model;
  const ideas = useChoices(
    () => {
      const { loras, referenceIds } = draftContext(current()?.caps);
      return ["ideas", current()?.caps.kind, loras, referenceIds, round()];
    },
    async () =>
      (
        (
          await askIdeas({
            model: props.model,
            generationModel: current()?.id,
            loras: draftContext(current()?.caps).loras,
            referenceIds: draftContext(current()?.caps).referenceIds,
            offered: offered(),
          })
        ).ideas ?? []
      ).map((i) => ({
        label: i.label,
        brief: i.brief,
        text: i.prompt,
        steps: i.steps,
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
              <Choice onClick={() => props.pick(i)}>
                <span class="block truncate">{i.label}</span>
                <Show when={i.brief}>
                  <span class="block truncate text-xs text-muted">{i.brief}</span>
                </Show>
              </Choice>
            )}
          </For>
        </Loading>
        <hr class="my-1 border-separator" />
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
