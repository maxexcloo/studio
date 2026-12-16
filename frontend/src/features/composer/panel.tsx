import type { JSX } from "@solidjs/web";
import { ArrowUp, Check, Film, Image, Undo2, X } from "lucide";
import { animate } from "motion/mini";
import { createMemo, createSignal, flush, onSettled, Show } from "solid-js";

import type { StudioRequest } from "../../api/types.gen";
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
import { CompactChips } from "./chip";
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
import { error, label, sent, useCount, useGenerate } from "./submit";

/** "≈ 25 s · 2 Credits" before spending, handed to what shows it. */
function Estimate(props: {
  job: StudioRequest<"POST /api/estimate">;
  children: (text: () => string) => JSX.Element;
}) {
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
  return <>{props.children(text)}</>;
}

/**
 * The expanded composer under the prompt: the chips in Studio's order (Build, Model, References, Mask,
 * LoRAs, Size & Aspect, Count or Length, Seed, Settings, Enhance, Compare, Presets), then the output switch,
 * Clear, Recent, AI tools and Generate.
 */
export default function Panel(props: { flush?: boolean; onSent: () => void }) {
  const me = useMe(),
    gen = useGenerate(),
    count = useCount();
  const caps = () => gen.current()?.caps;
  const [undo, setUndo] = createSignal<{ run: () => void; at: number } | null>(null);
  const undoable = createMemo(() => {
    const u = undo();
    return u && u.at === revision() ? u : null;
  });
  const generate = async () => {
    if (await gen.run()) props.onSent();
  };
  let el!: HTMLDivElement, chips!: HTMLDivElement;
  // Chips drop their names once their row would wrap, and wrap only if it still doesn't fit.
  const [compact, setCompact] = createSignal(false, { ownedWrite: true });
  let named = 0;
  onSettled(() => {
    const fit = new ResizeObserver(() => {
      if (!compact()) {
        const kids = ([...chips.children] as HTMLElement[]).filter((k) => k.offsetWidth);
        const gap = parseFloat(getComputedStyle(chips).columnGap) || 0;
        named = kids.reduce((w, k) => w + k.offsetWidth + gap, -gap);
      }
      setCompact(named > chips.clientWidth);
    });
    fit.observe(chips);
    return () => fit.disconnect();
  });
  onSettled(() => {
    animate(
      el,
      { opacity: [0, 1], transform: ["translateY(12px)", "translateY(0px)"] },
      SPRING,
    ).finished.then(() => (el.style.transform = ""));
  });

  // Generate names only its verb, as the chips and the output switch already say what it makes;
  // its tooltip gives the estimate or what blocks it.
  const send = (estimate: () => string) => (
    <Button
      data-send
      aria-label={sent() ? undefined : label(draft(), gen.current(), false, count())}
      aria-disabled={gen.reasons().length || gen.pending() ? "true" : undefined}
      title={desktop() ? gen.reasons()[0] || estimate() || undefined : undefined}
      onClick={generate}
      class={[
        "pointer-events-auto! ml-auto shrink-0",
        // Narrower on phones, so it stays on the tools row.
        { "px-3!": !desktop() },
      ]}
    >
      <Show
        when={sent()}
        fallback={
          <>
            {label(draft(), gen.current(), true, count())}
            <Icon of={ArrowUp} />
          </>
        }
      >
        <Icon of={Check} />
        Sent
      </Show>
    </Button>
  );

  return (
    <div ref={el} class={["min-h-0 space-y-2 pt-1", { "px-1": !props.flush }]}>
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
      <div ref={chips} role="group" aria-label="Generation Inputs" class="flex flex-wrap gap-1.5">
        <CompactChips value={compact}>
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
          <Show
            when={
              !gen.current()?.cloud ||
              gen.current()?.qualities?.length ||
              (composer.kind === "video" && gen.current()?.caps.audio)
            }
          >
            <SettingsChip />
          </Show>
          <EnhanceChip />
          <AssistantChip />
          <Show when={composer.kind === "image" && hasPlugin(me, "compare")}>
            <CompareChip />
          </Show>
          <PresetsChip />
        </CompactChips>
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
              variant="secondary"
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
              variant="secondary"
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
        <span class="flex-1" />
        <Show when={gen.current()} fallback={send(() => "")}>
          <Estimate job={gen.job()}>{send}</Estimate>
        </Show>
      </div>
      <Show
        when={
          error() ||
          (!desktop() && gen.reasons()[0] && draft().prompt.trim() ? gen.reasons()[0] : "")
        }
      >
        {(why) => (
          <p
            role="status"
            class={[
              "pb-1 text-xs",
              { "px-1": !props.flush },
              error() ? "text-danger" : "text-muted",
            ]}
          >
            {why()}
          </p>
        )}
      </Show>
    </div>
  );
}
