import { useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { ArrowUp, AudioLines, Check, Ellipsis, Film, Image, Undo2, X } from "lucide";
import { createEffect, createMemo, createSignal, flush, onCleanup, Show } from "solid-js";

import { useFirstFrame } from "../../lib/reveal";
import { desktop } from "../../lib/viewport";
import { useMediaModels } from "../../queries/models";
import { hasPlugin, useMe } from "../../queries/settings";
import { animate, reducedMotion, SLIDE } from "../../theme/motion";
import { Button } from "../../ui/button";
import { ClampedText } from "../../ui/clamped-text";
import { Icon } from "../../ui/icon";
import { CompactChips, PickerChip } from "../../ui/picker-chip";
import { Segmented } from "../../ui/segmented";
import { TextArea } from "../../ui/text-field";
import { GALLERIES, kindAt } from "../gallery/state";
import { iterating, leaveModes } from "../iterate/trail";
import { WriterChip } from "../iterate/writer";
import { page } from "../shell/pages";
import { AssistantChip } from "./assistant";
import { DurationChip, Instructions, VoiceChip } from "./audio";
import { useChipFit } from "./chip-fit";
import { CompareChip } from "./compare-chip";
import { clearDraft, composer, draft, revision, switchKind, updateDraft, type Kind } from "./draft";
import { Estimate } from "./estimate";
import { FieldClear } from "./field-clear";
import { LorasChip } from "./loras";
import { MaskChip } from "./mask";
import { ModelChip } from "./model-chip";
import { RecentChip } from "./recent";
import { ReferencesChip } from "./references";
import { CountChip, LengthChip, SeedChip, SettingsChip } from "./settings-chip";
import { SizeChip } from "./size-chip";
import { CurrentModel, error, label, readCurrent, sent, useCount, useGenerate } from "./submit";

/**
 * The expanded composer under the prompt: the chips in Studio's order (Model, References, Mask,
 * LoRAs, Size & Aspect, Count or Length, Settings, then Seed, AI Tools and Compare), then the
 * output switch, Clear, Recent and Generate. Desktops keep it all on one row: chips drop their
 * names first, then the last three move into More. Phones keep every name and wrap.
 */
type PanelProps = { flush?: boolean; shown: boolean; onSent: () => void };
/** How long Generate's Sent shows before the composer reacts to the send. */
const SENT_SEEN = 600;
export default function Panel(props: PanelProps) {
  return (
    <CurrentModel value={readCurrent()}>
      <Expanded {...props} />
    </CurrentModel>
  );
}

/** While `when`, as in a phone's drawer that builds the panel as it opens, mounts a frame later in a task of its own. */
function NextFrame(props: { when?: boolean; children: JSX.Element }) {
  const framed = useFirstFrame();
  return <Show when={!props.when || framed()}>{props.children}</Show>;
}

function Expanded(props: PanelProps) {
  const navigate = useNavigate();
  const me = useMe(),
    gen = useGenerate(),
    count = useCount();
  const caps = () => gen.current()?.caps;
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
  const [undo, setUndo] = createSignal<{ run: () => void; at: number } | null>(null);
  const undoable = createMemo(() => {
    const u = undo();
    return u && u.at === revision() ? u : null;
  });
  // Generate's Sent shows for a moment before a phone's composer closes, and a tap meanwhile
  // sends nothing more.
  let closing: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(closing));
  const generate = async () => {
    if (closing) return;
    if (!(await gen.run())) return;
    closing = setTimeout(() => {
      closing = undefined;
      props.onSent();
    }, SENT_SEEN);
  };
  let el!: HTMLDivElement, chips!: HTMLDivElement;
  const step = useChipFit(() => chips);
  const compact = () => desktop() && step() > 0;
  const more = () => compact() && step() > 1;
  // The dock keeps the panel built while collapsed and shows it again rising; inside the phone
  // drawer (`flush`), the sheet itself supplies the slide-up motion.
  createEffect(
    () => props.shown,
    (on) => {
      if (!on || props.flush || reducedMotion.matches) return;
      animate(
        el,
        { opacity: [0, 1], transform: ["translateY(4px)", "translateY(0px)"] },
        SLIDE,
      ).finished.then(() => (el.style.transform = ""));
    },
  );

  // What blocks Generate, but for an empty draft's ask for a prompt or models still loading.
  const blocked = () => {
    const b = gen.blocks()[0];
    return gen.current() && b && !b.why.startsWith("Write") ? b : undefined;
  };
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
        <Icon of={Check} class="pop" />
        Sent
      </Show>
    </Button>
  );

  const lesser = () => (
    <>
      <SeedChip />
      <AssistantChip />
      <Show when={composer.kind === "image" && hasPlugin(me, "compare")}>
        <CompareChip />
      </Show>
    </>
  );

  return (
    <div
      ref={el}
      class={[
        "min-h-0 pt-1",
        desktop() ? "space-y-2" : "space-y-1",
        { "px-1": !props.flush, hidden: !props.shown },
      ]}
    >
      <Show when={composer.kind === "audio" && caps()?.instructions}>
        <Instructions />
      </Show>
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
      <div class={desktop() ? "flex items-start gap-1.5" : "space-y-1"}>
        <div
          ref={chips}
          role="group"
          aria-label="Generation Inputs"
          class={["flex min-w-0 flex-1 flex-wrap", desktop() ? "gap-1.5" : "gap-1"]}
        >
          <CompactChips value={compact}>
            <Show when={iterating() && hasPlugin(me, "chat")}>
              <WriterChip />
            </Show>
            <ModelChip />
            <Show when={composer.kind === "audio"}>
              <DurationChip />
              <VoiceChip />
              <SeedChip />
            </Show>
            <Show when={composer.kind !== "audio"}>
              <NextFrame when={props.flush}>
                <ReferencesChip />
                <MaskChip />
                <Show when={caps()?.loras}>
                  <LorasChip />
                </Show>
                <SizeChip />
                <Show when={composer.kind === "image"} fallback={<LengthChip />}>
                  <Show when={!gen.current()?.cloud}>
                    <CountChip />
                  </Show>
                </Show>
                <NextFrame when={props.flush}>
                  <Show
                    when={
                      !gen.current()?.cloud ||
                      gen.current()?.qualities?.length ||
                      (composer.kind === "video" && gen.current()?.caps.audio)
                    }
                  >
                    <SettingsChip />
                  </Show>
                  <Show when={more()} fallback={lesser()}>
                    <PickerChip label="More" icon={<Icon of={Ellipsis} />}>
                      {() => (
                        <CompactChips value={() => false}>
                          <div class="flex flex-wrap gap-1.5">{lesser()}</div>
                        </CompactChips>
                      )}
                    </PickerChip>
                  </Show>
                </NextFrame>
              </NextFrame>
            </Show>
          </CompactChips>
        </div>
        <div
          role="group"
          aria-label="Generation Actions"
          class={["flex items-center gap-1", desktop() ? "shrink-0" : "min-h-11 flex-wrap"]}
        >
          <NextFrame when={props.flush}>
            <Show when={!iterating()}>
              <Segmented<Kind>
                label="Output"
                value={composer.kind}
                // On a gallery, each output is its page, whose kind the composer then takes.
                href={kindAt(`/${page()}`) ? (k) => GALLERIES[k] : undefined}
                onChange={(k) =>
                  kindAt(`/${page()}`) ? navigate(GALLERIES[k], { scroll: false }) : switchKind(k)
                }
                options={outputs().map((o) => ({
                  value: o.value,
                  title: desktop() && !compact() ? undefined : o.name,
                  label:
                    desktop() && !compact() ? (
                      o.name
                    ) : (
                      <>
                        <Icon of={o.icon} class="size-5" />
                        <span class="sr-only">{o.name}</span>
                      </>
                    ),
                }))}
              />
            </Show>
            <Show
              when={undoable()}
              fallback={
                <Button
                  variant="secondary"
                  label="Clear"
                  onClick={() => {
                    const restoreMode = leaveModes(),
                      restore = clearDraft();
                    flush();
                    const run = () => {
                      restore();
                      restoreMode();
                    };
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
            <Show when={gen.current()} fallback={send(() => "")}>
              <Estimate job={gen.job()}>{send}</Estimate>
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
