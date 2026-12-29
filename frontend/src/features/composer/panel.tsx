import type { JSX } from "@solidjs/web";
import { ArrowUp, AudioLines, Film, Image } from "lucide";
import { createEffect, createSignal, onCleanup, Show } from "solid-js";

import { useFirstFrame } from "../../lib/reveal";
import { keyName } from "../../lib/shortcuts";
import { desktop, touchOnly } from "../../lib/viewport";
import { useMediaModels } from "../../queries/models";
import { hasPlugin, useMe } from "../../queries/settings";
import { animate, ENTER, glide, reducedMotion } from "../../theme/motion";
import { Button } from "../../ui/button";
import { ClampedText } from "../../ui/clamped-text";
import { Icon } from "../../ui/icon";
import { CompactChips } from "../../ui/picker-chip";
import { Segmented } from "../../ui/segmented";
import { TextArea } from "../../ui/text-field";
import { GALLERIES } from "../gallery/state";
import { iterating, leaveModes } from "../iterate/trail";
import { WriterChip } from "../iterate/writer";
import { AssistantChip } from "./assistant";
import { Instructions, VoiceChip } from "./audio";
import { DraftCharactersChip } from "./characters-chip";
import { CompareChip } from "./compare-chip";
import { clearDraft, composer, draft, updateDraft, type Kind } from "./draft";
import { CONTROLS } from "./drawer";
import { Estimate } from "./estimate";
import { FieldClear } from "./field-clear";
import { LorasChip } from "./loras";
import { MaskChip } from "./mask";
import { ModelChip, ModeSwitch } from "./model-chip";
import { generateKeys, useEnterSends } from "./prompt-tools";
import { RecentChip } from "./recent";
import { ReferenceStrip } from "./reference-strip";
import { ReferencesChip } from "./references";
import { CountChip, LengthChip, SeedChip, SettingsChip } from "./settings-chip";
import { SizeChip } from "./size-chip";
import {
  CurrentModel,
  error,
  label,
  readCurrent,
  sent,
  SENT_FOR,
  useCount,
  useGenerate,
} from "./submit";
import { ClearUndoButton } from "./undo";

/**
 * The expanded composer under the prompt: one shared chip layout across Image, Video and Audio
 * (the output switch on desktop, Draft or Quality for images, Model, mode inputs such as LoRAs, References, Characters, Mask, Size & Aspect or Voice, then Count or
 * Length, then AI Tools, Settings, Seed and Compare), with panel chips icon-only on desktop and
 * value chips always labelled.
 */
type PanelProps = {
  flush?: boolean;
  shown: boolean;
  onSent: () => void;
  onSwitchKind: (kind: Kind) => void;
};
export default function Panel(props: PanelProps) {
  return (
    <CurrentModel value={readCurrent()}>
      <Expanded {...props} />
    </CurrentModel>
  );
}

/** While `when`, as in a phone's drawer that builds the panel as it slides open, mounts a frame later in a task of its own. */
function NextFrame(props: { when?: boolean; onMount?: () => void; children: JSX.Element }) {
  const framed = useFirstFrame();
  const on = () => !props.when || reducedMotion.matches || framed();
  createEffect(on, (on) => {
    if (on) props.onMount?.();
  });
  return <Show when={on()}>{props.children}</Show>;
}

function Expanded(props: PanelProps) {
  const me = useMe(),
    gen = useGenerate(),
    count = useCount();
  const caps = () => gen.current()?.caps;
  // A phone's drawer keeps the height it loaded at until its chips, a frame or two later, fill it.
  const [built, setBuilt] = createSignal(false);
  // Audio is offered once a model's card says it makes it.
  const models = useMediaModels();
  const outputs = () =>
    [
      { value: "image" as const, name: "Image", icon: Image },
      { value: "video" as const, name: "Video", icon: Film },
      { value: "audio" as const, name: "Audio", icon: AudioLines },
    ].filter(
      (o) => o.value !== "audio" || composer.kind === "audio" || models.list("audio").length,
    );
  // Generate greys out for a moment before a phone's composer closes, and a tap meanwhile sends
  // nothing more.
  let closing: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(closing));
  const generate = async () => {
    if (closing) return;
    if (!(await gen.run())) return;
    closing = setTimeout(() => {
      closing = undefined;
      props.onSent();
    }, SENT_FOR);
  };
  let el!: HTMLDivElement;
  // The dock keeps the panel built while collapsed and shows it again rising; inside the phone
  // drawer (`flush`), the sheet itself supplies the slide-up motion.
  createEffect(
    () => props.shown,
    (on) => {
      if (!on || props.flush || reducedMotion.matches) return;
      animate(
        el,
        { opacity: [0, 1], transform: ["translateY(4px)", "translateY(0px)"] },
        ENTER,
      ).finished.then(() => (el.style.transform = ""));
    },
  );

  // What blocks Generate, but for an empty draft's ask for a prompt or models still loading.
  const blocked = () => {
    const b = gen.blocks()[0];
    return gen.current() && b && !b.empty ? b : undefined;
  };
  // Generate names only its verb, as the chips and the output switch already say what it makes;
  // its tooltip gives what blocks it, or the key that sends, after the estimate where Iterate's
  // writer leaves its line no room.
  const enter = useEnterSends();
  const hint = (estimate: string) =>
    [iterating() && estimate, !touchOnly && keyName(generateKeys(enter()).split(" or ")[0]!)]
      .filter(Boolean)
      .join(" · ");
  const send = (estimate: () => string) => (
    <Button
      data-send
      aria-label={label(draft(), gen.current(), false, count())}
      aria-disabled={gen.reasons().length || gen.pending() || sent() ? "true" : undefined}
      title={desktop() ? gen.reasons()[0] || hint(estimate()) : undefined}
      onClick={generate}
      class={[
        "pointer-events-auto! ml-auto shrink-0",
        // Narrower on phones, so it stays on the tools row.
        { "px-3!": !desktop() },
      ]}
    >
      {label(draft(), gen.current(), true, count())}
      <Icon of={ArrowUp} />
    </Button>
  );

  // The estimate shows only in a wide composer (56rem) and takes only the room left before
  // Clear, so it never moves or wraps the row; where it doesn't fit whole it wraps out of sight
  // below its one line rather than showing cut off.
  const actions = (estimate: () => string) => (
    <>
      <Show when={!desktop()}>{output()}</Show>
      <Show when={!iterating()}>
        <span class="flex h-[1lh] w-0 min-w-0 grow flex-wrap justify-end overflow-hidden text-xs text-muted">
          <span class="h-full" />
          <span class="hidden whitespace-nowrap @min-[56rem]:block">{estimate()}</span>
        </span>
      </Show>
      <ClearUndoButton
        clear={() => {
          leaveModes();
          clearDraft();
        }}
      />
      {send(estimate)}
    </>
  );

  // The output switch: icon-only links to each mode's gallery page, keeping the composer open on click.
  const output = () => (
    <Show when={!iterating()}>
      <Segmented<Kind>
        label="Output"
        value={composer.kind}
        href={(k) => GALLERIES[k]}
        onChange={props.onSwitchKind}
        options={outputs().map((o) => ({
          value: o.value,
          title: o.name,
          label: (
            <>
              <Icon of={o.icon} />
              <span class="sr-only">{o.name}</span>
            </>
          ),
        }))}
      />
    </Show>
  );

  // A desktop's foot row, where it holds the output switch; Iterate has none, so its chips and actions share one row, wrapping only where the composer is narrow.
  const split = () => desktop() && !iterating();
  // An image's chips, Draft or Quality among them, need more room to share the foot row.
  const long = () => composer.kind === "image";

  return (
    <div
      ref={el}
      class={[
        "min-h-0 pt-1",
        desktop() ? "space-y-2" : "space-y-1",
        { "@container": desktop(), "px-1": !props.flush, hidden: !props.shown },
        props.flush && !built() && CONTROLS,
      ]}
    >
      <Show when={composer.kind === "audio" && caps()?.instructions}>
        <Instructions />
      </Show>
      <Show when={caps()?.negative}>
        <div class="flex animate-view-enter items-start gap-1">
          <TextArea
            hideLabel
            label="Negative Prompt"
            value={draft().negative}
            onChange={(negative) => updateDraft({ negative })}
            rows={1}
            placeholder="Leave out…"
            class="max-h-24 min-h-9 bg-default/60! py-[max(0px,calc((--spacing(9)-1lh)/2))] text-base! md:text-sm!"
          />
          <FieldClear
            label="Negative Prompt"
            value={draft().negative}
            onChange={(negative) => updateDraft({ negative })}
          />
          <RecentChip field="negative" />
        </div>
      </Show>
      <ReferenceStrip />
      {/* The foot row never wraps: the output switch at its left, the actions at its right. The chips take a row above it, or sit between the two where the composer is wide enough, the model's name cutting short first. */}
      <div
        data-rides
        class={[
          "flex flex-wrap items-center gap-1.5 pointer-coarse:gap-y-3",
          desktop() && (long() ? "@min-[62rem]:flex-nowrap" : "@min-[52rem]:flex-nowrap"),
        ]}
      >
        <Show when={desktop()}>{output()}</Show>
        <div
          ref={glide()}
          role="group"
          aria-label="Generation Inputs"
          class={[
            "flex min-w-0 flex-wrap items-center pointer-coarse:gap-y-3",
            iterating() ? "flex-1 gap-1" : "gap-1.5",
            desktop() && (long() ? "@min-[62rem]:flex-nowrap" : "@min-[52rem]:flex-nowrap"),
            split() && "order-first basis-full",
            split() &&
              (long()
                ? "@min-[62rem]:order-none @min-[62rem]:basis-auto"
                : "@min-[52rem]:order-none @min-[52rem]:basis-auto"),
          ]}
        >
          <CompactChips value={desktop}>
            <Show when={iterating()}>
              {/* Keeps short names like Fixture Chat whole before shrinking on very long model names. */}
              <div class="flex max-w-max min-w-32 shrink">
                <WriterChip />
              </div>
            </Show>
            <ModeSwitch />
            <ModelChip shrink={desktop()} />
            <NextFrame when={props.flush}>
              <Show when={caps()?.loras && me.data?.access.features?.loras !== false}>
                <LorasChip />
              </Show>
              <ReferencesChip />
              <DraftCharactersChip />
              <MaskChip />
              <Show when={composer.kind !== "audio"}>
                <SizeChip />
              </Show>
              <VoiceChip />
              <Show when={composer.kind === "image"}>
                <CountChip />
              </Show>
              <LengthChip />
              <NextFrame when={props.flush} onMount={() => setBuilt(true)}>
                <Show when={composer.kind !== "audio"}>
                  <AssistantChip />
                </Show>
                <Show
                  when={
                    !gen.current()?.cloud ||
                    gen.current()?.qualities?.length ||
                    (composer.kind === "video" && gen.current()?.caps.audio)
                  }
                >
                  <SettingsChip />
                </Show>
                <SeedChip />
                <Show when={composer.kind === "image" && hasPlugin(me, "compare")}>
                  <CompareChip />
                </Show>
              </NextFrame>
            </NextFrame>
          </CompactChips>
        </div>
        <div
          role="group"
          aria-label="Generation Actions"
          class={[
            "ml-auto flex shrink-0 items-center gap-1",
            desktop() ? !iterating() && "grow" : "min-h-11 w-full flex-wrap",
          ]}
        >
          <NextFrame when={props.flush}>
            <Show when={gen.current()} fallback={actions(() => "")}>
              <Estimate job={gen.job()}>{actions}</Estimate>
            </Show>
          </NextFrame>
        </div>
      </div>
      <Show when={error() || blocked()?.why}>
        {(why) => (
          <div
            role="status"
            class={[
              "flex animate-rise items-center gap-2 pb-1 text-xs",
              { "px-1": !props.flush },
              error() ? "text-danger" : "text-muted",
            ]}
          >
            <ClampedText text={why()} class="flex-1" />
            <Show when={!error() && blocked()?.fix}>
              {(fix) => (
                <Button size="sm" variant="secondary" class="shrink-0" onClick={fix().apply}>
                  {fix().label}
                </Button>
              )}
            </Show>
          </div>
        )}
      </Show>
    </div>
  );
}
