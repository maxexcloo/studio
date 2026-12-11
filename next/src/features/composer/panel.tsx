import { ArrowUp, Check, Film, Image, Undo2, X } from "lucide";
import { animate } from "motion/mini";
import { createMemo, createSignal, flush, onSettled, Show } from "solid-js";
import type { StudioRequest } from "studio-web/types";

import { desktop } from "../../lib/viewport";
import { useEstimate } from "../../queries/composer";
import { hasPlugin, useMe } from "../../queries/settings";
import { SPRING } from "../../theme/motion";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Segmented } from "../../ui/segmented";
import { TextArea } from "../../ui/text-field";
import { AssistantChip } from "./assistant";
import { BuildChip } from "./build";
import { CompareChip } from "./compare-chip";
import { clearDraft, composer, draft, revision, switchKind, updateDraft, type Kind } from "./draft";
import { EnhanceChip } from "./enhance-chip";
import { FieldClear } from "./field-clear";
import { LorasChip } from "./loras";
import { MaskChip } from "./mask";
import { ModelChip } from "./model-chip";
import { PresetsChip } from "./presets";
import { RecentChip } from "./recent";
import { ReferencesChip } from "./references";
import { CountChip, LengthChip, SeedChip, SettingsChip } from "./settings-chip";
import { SizeChip } from "./size-chip";
import { error, label, useGenerate } from "./submit";

/** "≈ 25 s · 2 Credits" before spending. */
function Estimate(props: { job: StudioRequest<"POST /api/estimate"> }) {
  const estimate = useEstimate(() => props.job);
  const text = () => {
    const e = estimate.isSuccess ? estimate.data : undefined;
    if (!e) return "";
    const n = draft().compare?.values.length ?? 1,
      s = (e.seconds ?? 0) * n;
    return [
      s && `≈ ${s < 90 ? `${s} s` : `${Math.round(s / 60)} min`}`,
      e.credits && `${e.credits * n} Credits`,
    ]
      .filter(Boolean)
      .join(" · ");
  };
  return <span class="hidden text-xs text-muted tabular-nums sm:inline">{text()}</span>;
}

/**
 * The expanded composer under the prompt: the chip rail in Studio's order (Build, Model, References, Mask,
 * LoRAs, Size & Aspect, Count or Length, Seed, Settings, Enhance, Compare, Presets), then the output switch,
 * Clear, Recent, AI tools, the estimate and Generate.
 */
export default function Panel(props: { onSent: () => void }) {
  const me = useMe(),
    gen = useGenerate();
  const caps = () => gen.current()?.caps;
  const [undo, setUndo] = createSignal<{ run: () => void; at: number } | null>(null);
  const [sent, setSent] = createSignal(false);
  const undoable = createMemo(() => {
    const u = undo();
    return u && u.at === revision() ? u : null;
  });
  const generate = async () => {
    if (gen.reasons().length || gen.pending()) return;
    if (await gen.run()) {
      setSent(true);
      setTimeout(() => setSent(false), 1500);
      props.onSent();
    }
  };
  let el!: HTMLDivElement;
  onSettled(() => {
    animate(el, { opacity: [0, 1], transform: ["translateY(12px)", "translateY(0px)"] }, SPRING);
  });

  return (
    <div
      ref={el}
      class="min-h-0 space-y-2 px-1 pt-1"
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          void generate();
        }
      }}
    >
      <Show when={caps()?.negative}>
        <div class="flex items-start gap-1">
          <TextArea
            label="Negative Prompt"
            value={draft().negative}
            onChange={(negative) => updateDraft({ negative })}
            rows={1}
            placeholder="Leave out…"
            class="max-h-24 min-h-9 border-0! bg-default/60! text-base! shadow-none! md:text-sm!"
          />
          <FieldClear
            label="Negative Prompt"
            value={draft().negative}
            onChange={(negative) => updateDraft({ negative })}
          />
          <RecentChip field="negative" />
        </div>
      </Show>
      <div
        role="group"
        aria-label="Generation Inputs"
        class="-mx-3 flex gap-1.5 overflow-x-auto px-3 pb-0.5 [scrollbar-width:none] md:flex-wrap"
      >
        <BuildChip />
        <ModelChip />
        <ReferencesChip />
        <Show when={caps()?.inpaint}>
          <MaskChip />
        </Show>
        <Show when={caps()?.loras}>
          <LorasChip />
        </Show>
        <SizeChip />
        <Show when={composer.kind === "image"} fallback={<LengthChip />}>
          <Show when={!gen.current()?.cloud}>
            <CountChip />
          </Show>
        </Show>
        <SeedChip />
        <Show when={!gen.current()?.cloud || gen.current()?.qualities?.length}>
          <SettingsChip />
        </Show>
        <EnhanceChip />
        <Show when={composer.kind === "image" && hasPlugin(me, "compare")}>
          <CompareChip />
        </Show>
        <PresetsChip />
      </div>
      <div role="group" aria-label="Generation Actions" class="flex flex-wrap items-center gap-1">
        <Segmented<Kind>
          label="Output"
          value={composer.kind}
          onChange={switchKind}
          options={[
            {
              value: "image",
              label: desktop() ? (
                "Image"
              ) : (
                <>
                  <Icon of={Image} class="size-5" />
                  <span class="sr-only">Image</span>
                </>
              ),
            },
            {
              value: "video",
              label: desktop() ? (
                "Video"
              ) : (
                <>
                  <Icon of={Film} class="size-5" />
                  <span class="sr-only">Video</span>
                </>
              ),
            },
          ]}
        />
        <Show
          when={undoable()}
          fallback={
            <Button
              variant="ghost"
              label="Clear"
              onClick={() => {
                const run = clearDraft();
                flush();
                setUndo({ run, at: revision() });
              }}
            >
              <Icon of={X} />
            </Button>
          }
        >
          {(u) => (
            <Button
              variant="ghost"
              label="Undo Clear"
              onClick={() => {
                u().run();
                setUndo(null);
              }}
            >
              <Icon of={Undo2} />
            </Button>
          )}
        </Show>
        <RecentChip />
        <AssistantChip />
        <span class="flex-1" />
        <Show when={gen.current()}>
          <Estimate job={gen.job()} />
        </Show>
        <Button
          variant="brand"
          aria-disabled={gen.reasons().length || gen.pending() ? "true" : undefined}
          title={desktop() ? gen.reasons()[0] : undefined}
          onClick={generate}
          class={[
            "pointer-events-auto! ml-auto shrink-0 rounded-full",
            // Narrower on phones, so it stays on the tools row.
            { "opacity-50": !!gen.reasons().length, "px-3!": !desktop() },
          ]}
        >
          <Show
            when={sent()}
            fallback={
              <>
                {label(draft(), gen.current(), !desktop())}
                <Icon of={ArrowUp} />
              </>
            }
          >
            <Icon of={Check} />
            Sent
          </Show>
        </Button>
      </div>
      <Show
        when={
          error() ||
          (!desktop() && gen.reasons()[0] && draft().prompt.trim() ? gen.reasons()[0] : "")
        }
      >
        {(why) => (
          <p role="status" class={["px-1 pb-1 text-xs", error() ? "text-danger" : "text-muted"]}>
            {why()}
          </p>
        )}
      </Show>
    </div>
  );
}
