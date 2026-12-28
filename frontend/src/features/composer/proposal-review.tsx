import { Check, Layers, Sparkles, X } from "lucide";
import { createEffect, createMemo, createSignal, For, Loading, Show, untrack } from "solid-js";

import type { ChatLoraPick, ChatNextStep } from "../../api/types.gen";
import { firstReady } from "../../data/models";
import { ready, reportError } from "../../queries/client";
import { askAssistant, useAssistantModel } from "../../queries/composer";
import { useLoras, useLoraTitle, type Lora as LibraryLora } from "../../queries/library";
import { useMediaModels } from "../../queries/models";
import { hasPlugin, useMe, useWorkDefaults } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { byLabel } from "../../ui/menu-items";
import { applyPatch, draftContext } from "./assistant-parts";
import { composer, draft, updateDraft, type Lora } from "./draft";
import { addLoraToDraft } from "./loras";
import { busy, previewed, proposal, setBusy, stoppable } from "./proposal";
import { editing } from "./submit";

/** Compatible visible LoRA suggestions not already attached to the draft. */
export function filterSuggestedLoras(
  picks: ChatLoraPick[],
  compatible: LibraryLora[],
  attached: Lora[],
) {
  const usable = new Set(compatible.filter((l) => !l.hidden && !l.unreviewed).map((l) => l.name));
  const existing = new Set(attached.map((l) => l.name));
  return picks.filter((p) => usable.has(p.name) && !existing.has(p.name));
}

/** Whether the model has at least one visible compatible LoRA not already in the draft. */
export function hasUnattachedLoras(compatible: LibraryLora[], attached: Lora[]) {
  const existing = new Set(attached.map((l) => l.name));
  return compatible.some((l) => !l.hidden && !l.unreviewed && !existing.has(l.name));
}

/**
 * Post-generation review bar under an assistant proposal: lazily suggests compatible LoRAs and
 * concrete changes without blocking typing or Generate, and cancels cleanly if the draft moves on.
 */
export function ProposalReview() {
  const me = useMe();
  return (
    <Show
      when={
        hasPlugin(me, "chat") &&
        me.data?.access.features?.promptAssistant &&
        composer.kind !== "audio" &&
        proposal()?.review &&
        !busy()
      }
    >
      <Loading fallback={null}>
        <ReviewStrip />
      </Loading>
    </Show>
  );
}

function ReviewStrip() {
  const me = useMe();
  const models = useMediaModels();
  const work = useWorkDefaults();
  const assistantModel = useAssistantModel();
  const titleOf = useLoraTitle();

  // Read loaded models without suspending or throwing in the status bar above the prompt.
  const current = createMemo(() => {
    const list = models.loaded(composer.kind);
    const defaults = ready(work);
    const chosen =
      composer.kind === "image"
        ? defaults?.imageModel
        : composer.kind === "video"
          ? defaults?.videoModel
          : undefined;
    return (
      list.find((p) => p.id === draft().model) ??
      list.find((p) => p.id === chosen) ??
      firstReady(list)
    );
  });

  const active = () => {
    const p = proposal();
    return p?.review && !busy() && draft().prompt.trim() && draft().prompt === p.after
      ? p
      : undefined;
  };

  const [dismissed, setDismissed] = createSignal<number | null>(null);
  const [loras, setLoras] = createSignal<ChatLoraPick[]>([]);
  const [changes, setChanges] = createSignal<ChatNextStep[]>([]);
  const [loadingLoras, setLoadingLoras] = createSignal(false);
  const [loadingChanges, setLoadingChanges] = createSignal(false);

  const canSuggestLoras = () =>
    !!active() && !!current()?.caps.loras && me.data?.access.features?.loras !== false;
  const fits = useLoras(() => (canSuggestLoras() ? current()?.id : undefined), canSuggestLoras);
  const compatible = () => ready(fits) ?? [];

  createEffect(
    () => {
      const p = active();
      return {
        id: p?.id,
        prompt: p?.after ?? "",
        writer: assistantModel(),
        modelId: current()?.id,
        hidden: !!p && dismissed() === p.id,
      };
    },
    ({ id, prompt, writer, modelId, hidden }) => {
      if (!id || !prompt.trim() || !writer || hidden) {
        setChanges([]);
        setLoadingChanges(false);
        return;
      }
      const ac = new AbortController();
      setChanges([]);
      setLoadingChanges(true);
      void askAssistant(
        {
          action: "suggest",
          model: writer,
          generationModel: modelId,
          prompt,
          ...untrack(() => draftContext(current()?.caps)),
        },
        ac.signal,
      )
        .then(
          (out) => {
            if (!ac.signal.aborted) setChanges(byLabel(out.steps ?? []));
          },
          () => {},
        )
        .finally(() => {
          if (!ac.signal.aborted) setLoadingChanges(false);
        });
      return () => ac.abort();
    },
  );

  createEffect(
    () => {
      const p = active();
      return {
        id: p?.id,
        prompt: p?.after ?? "",
        writer: assistantModel(),
        model: current(),
        can: canSuggestLoras(),
        loaded: fits.isSuccess,
        hidden: !!p && dismissed() === p.id,
      };
    },
    ({ id, prompt, writer, model, can, loaded, hidden }) => {
      if (!id || !prompt.trim() || !writer || !model || !can || hidden || !loaded) {
        setLoras([]);
        setLoadingLoras(false);
        return;
      }
      const avail = untrack(compatible);
      if (
        !hasUnattachedLoras(
          avail,
          untrack(() => draft().loras),
        )
      ) {
        setLoras([]);
        setLoadingLoras(false);
        return;
      }
      const ac = new AbortController();
      setLoras([]);
      setLoadingLoras(true);
      void askAssistant(
        {
          action: "loras",
          model: writer,
          generationModel: model.id,
          prompt,
          referenceIds: untrack(() => (editing(draft(), model) ? draft().references : undefined)),
          sourceId: untrack(() => draft().parentId),
        },
        ac.signal,
      )
        .then(
          (out) => {
            if (!ac.signal.aborted)
              setLoras(
                filterSuggestedLoras(
                  out.loras ?? [],
                  untrack(compatible),
                  untrack(() => draft().loras),
                ),
              );
          },
          () => {},
        )
        .finally(() => {
          if (!ac.signal.aborted) setLoadingLoras(false);
        });
      return () => ac.abort();
    },
  );

  const toggleLora = (pick: ChatLoraPick) => {
    const stack = draft().loras;
    if (stack.some((s) => s.name === pick.name)) {
      updateDraft({ loras: stack.filter((s) => s.name !== pick.name) });
      return;
    }
    addLoraToDraft(pick, compatible());
  };

  const applyChange = async (step: ChatNextStep) => {
    const writer = assistantModel();
    if (!writer) return;
    const wasPreviewed = previewed();
    const model = current();
    const mode =
      model?.caps.kind === "video"
        ? undefined
        : draftContext(model?.caps).referenceIds.length
          ? "edit"
          : "recreate";
    setBusy("Changing Prompt…");
    try {
      const out = await stoppable((signal) =>
        askAssistant(
          {
            action: "ask-change",
            model: writer,
            generationModel: model?.id,
            prompt: draft().prompt,
            ...draftContext(model?.caps),
            change: step.request,
            ...(mode && { mode }),
          },
          signal,
        ),
      );
      if (out?.patch) applyPatch(out.patch, { enhanced: wasPreviewed, review: true });
    } catch (e) {
      reportError(e);
    } finally {
      setBusy("");
    }
  };

  const loading = () => loadingLoras() || loadingChanges();
  const hasSuggestions = () => loras().length > 0 || changes().length > 0;
  const visible = () =>
    !!active() && dismissed() !== active()!.id && (loading() || hasSuggestions());
  const dismiss = () => {
    const id = active()?.id;
    if (id !== undefined) setDismissed(id);
  };

  return (
    <Show when={visible()}>
      <Show
        when={hasSuggestions()}
        fallback={
          <div class="flex items-center gap-1.5 text-xs text-muted">
            <Spinner class="size-3.5" />
            <span class="min-w-0 flex-1 truncate">Checking prompt…</span>
            <Button
              variant="ghost"
              size="sm"
              label="Dismiss Suggestions"
              tone="muted"
              onClick={dismiss}
              class="-my-1 -mr-2 h-6! w-6!"
            >
              <Icon of={X} class="size-3.5!" />
            </Button>
          </div>
        }
      >
        <div
          role="group"
          aria-label="Prompt Suggestions"
          class="flex flex-wrap items-center gap-1.5 text-xs text-muted"
        >
          <For each={loras()} keyed={(l) => l.name}>
            {(l) => {
              const attached = () => draft().loras.some((s) => s.name === l().name);
              const name = () => titleOf(l().name);
              return (
                <Button
                  size="sm"
                  variant={attached() ? "accent" : "tertiary"}
                  aria-pressed={attached() ? "true" : "false"}
                  title={l().reason || (attached() ? `Remove ${name()}.` : `Add ${name()}.`)}
                  onClick={() => toggleLora(l())}
                  class="h-6! max-w-full gap-1 px-2 text-xs"
                >
                  <Icon of={Layers} class="size-3.5!" />
                  <span class="truncate">{name()}</span>
                  <Show when={attached()}>
                    <Icon of={Check} class="size-3.5! shrink-0 text-accent" />
                  </Show>
                  <Show when={l().strength !== undefined}>
                    <span class="text-muted tabular-nums">{l().strength}</span>
                  </Show>
                </Button>
              );
            }}
          </For>
          <For each={changes()} keyed={(s) => s.label}>
            {(s) => (
              <Button
                size="sm"
                variant="tertiary"
                title={s().brief || s().request}
                onClick={() => void applyChange(s())}
                class="h-6! max-w-full gap-1 px-2 text-xs"
              >
                <Icon of={Sparkles} class="size-3.5!" />
                <span class="truncate">{s().label}</span>
              </Button>
            )}
          </For>
          <Show when={loading()}>
            <Spinner class="size-3.5" />
          </Show>
          <Button
            variant="ghost"
            size="sm"
            label="Dismiss Suggestions"
            tone="muted"
            onClick={dismiss}
            class="-my-1 -mr-2 ml-auto h-6! w-6!"
          >
            <Icon of={X} class="size-3.5!" />
          </Button>
        </div>
      </Show>
    </Show>
  );
}
