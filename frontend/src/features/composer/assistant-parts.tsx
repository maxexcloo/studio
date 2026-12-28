import { ChevronDown, Layers, Palette, RefreshCw, Sparkles } from "lucide";
import { createEffect, createSignal, For, Loading, Show } from "solid-js";

import type { ChatAssistantInputInput, JSONValue, QueueCapabilities } from "../../api/types.gen";
import { reportError } from "../../queries/client";
import { askAssistant, askIdeas, useChoices, useTemplates } from "../../queries/composer";
import type { MediaModel } from "../../queries/models";
import { hasPlugin, useMe } from "../../queries/settings";
import { Spinner } from "../../ui/empty";
import { PickerHeading } from "../../ui/grouped-picker";
import { Icon } from "../../ui/icon";
import { byLabel } from "../../ui/menu-items";
import { Choice } from "../../ui/picker-chip";
import { allows, templateFolders, templateLine } from "../gallery/template-menu";
import { composer, draft, updateDraft, type Draft } from "./draft";
import { sentPictures } from "./profile";
import { propose, type ProposeOptions, setBusy, stoppable } from "./proposal";
import { useCurrent } from "./submit";

/** What an asked-for change sets on the draft: the settings Studio lets a change patch. */
export function applyPatch(
  patch: Record<string, JSONValue>,
  options?: Pick<ProposeOptions, "enhanced" | "made" | "review" | "summary">,
) {
  const set: Partial<Draft> = {};
  if (typeof patch.negative_prompt === "string") set.negative = patch.negative_prompt;
  if (typeof patch.seed === "number") set.seed = String(patch.seed);
  if (typeof patch.sampler === "string") set.sampler = patch.sampler;
  // A negative prompt written with the prompt goes in with it, so one Undo takes both back.
  const both = typeof patch.prompt === "string" && set.negative;
  if (both) delete set.negative;
  updateDraft(set);
  if (typeof patch.prompt === "string")
    propose(patch.prompt, { ...options, negative: both || undefined });
}

/** What else shapes the draft's generation, for a writer: its enabled LoRAs, the pictures its model takes and the item it came from. */
export const draftContext = (caps: QueueCapabilities | undefined) => ({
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
  extra: Partial<ChatAssistantInputInput> = {},
): ChatAssistantInputInput => ({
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

/** Asks the assistant while the composer says `status`, which Stop Assistance ends, then hands on its answer. */
export async function assist(
  status: string,
  body: ChatAssistantInputInput,
  done: (out: Awaited<ReturnType<typeof askAssistant>>) => void,
) {
  setBusy(status);
  try {
    const out = await stoppable((signal) => askAssistant(body, signal));
    if (out) done(out);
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
  const folders = () =>
    props.mode ? templateFolders((styles.data ?? []).filter((s) => allows(s, props.mode!))) : [];
  return (
    <Show when={folders().length}>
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
                {(s) => (
                  <Choice
                    lead={<Icon of={Palette} />}
                    description={templateLine(s())}
                    onClick={() => props.pick(s().id, s().name)}
                  >
                    {s().name}
                  </Choice>
                )}
              </For>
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
