import { useMutation } from "@tanstack/solid-query";
import { Dices, Sparkles } from "lucide";
import { createEffect, createSignal, flush, For, Show } from "solid-js";

import { StudioError } from "../../api/client";
import { ROLES, type Role } from "../../app/openers/characters";
import type { From } from "../../app/openers/characters";
import { ReferencePreview } from "../../app/pages/slots";
import { useMe } from "../../queries/account/settings";
import { useCancel } from "../../queries/jobs/jobs";
import { useUploadReferences } from "../../queries/jobs/references";
import { useAssistantModel } from "../../queries/models/assistant";
import { Button } from "../../ui/buttons/button";
import { Segmented } from "../../ui/buttons/segmented";
import { TextArea, TextField } from "../../ui/fields/text-field";
import { WrittenArea } from "../../ui/fields/written-area";
import { FacetChoices } from "../../ui/filters/filter-facets";
import { DialogFooter } from "../../ui/layers/modal";
import { Sheet } from "../../ui/layers/sheet";
import { ErrorMessage } from "../../ui/marks/error-message";
import { Icon } from "../../ui/marks/icon";
import { toast } from "../../ui/notices/toast";
import { Section } from "../../ui/rows/section";
import { referenceFailed } from "../composer/draft/draft";
import { ModelSelect } from "../models/model-select";
import { modelLabel } from "../models/profile";
import { useCards } from "./cards";
import { begin, change, forget, making, move, place, type Making, type Step } from "./making";
import { PictureChooser } from "./picture-chooser";
import { PictureTile } from "./picture-tile";
import { inventCharacter, saveCharacter, writeCharacter } from "./queries";

const STEPS: { value: Step; label: string }[] = [
  { value: "start", label: "Start" },
  { value: "details", label: "Details" },
  { value: "pictures", label: "Pictures" },
];

/** Whether another character has the name, the one conflict saving meets. */
const taken = (e: unknown) => e instanceof StudioError && e.status === 409;

/** The wizard for each character asked for, kept mounted so it plays its exit. */
export default function Wizard(props: { from: From }) {
  const [open, setOpen] = createSignal(false);
  createEffect(
    () => props.from,
    (from) => {
      begin(from);
      setOpen(true);
    },
  );
  return (
    // Each character has steps of its own, so what one is still waiting for holds up no other.
    <Show when={making()?.run} keyed>
      {(_run) => (
        <Steps
          making={making()!}
          open={open()}
          onClose={(ended) => {
            if (ended) change({ ended });
            setOpen(false);
          }}
        />
      )}
    </Show>
  );
}

/**
 * New Character and Edit Character: a picture or a few words to start from, the name and appearance
 * the text model writes from them, then the reference pictures. Every step can be filled in by hand,
 * and nothing is kept until Create or Save. Appearance is text for generation models, so American
 * English.
 */
function Steps(props: {
  making: Making;
  open: boolean;
  /** `ended` drops what was made; otherwise the next opening carries on from here. */
  onClose: (ended: boolean) => void;
}) {
  const m = () => props.making;
  const me = useMe(),
    writer = useAssistantModel(),
    cards = useCards(),
    cancel = useCancel(),
    upload = useUploadReferences();
  const writes = () => !!me.data?.access.features?.promptAssistant && !!writer();
  // Start is what the text model writes from, so without one it goes straight to Details.
  const steps = () => (writes() && !m().id ? STEPS : STEPS.slice(1));
  const step = () => (steps().some((s) => s.value === m().step) ? m().step : "details");
  const last = () => step() === "pictures";
  const automatic = () => {
    const model = cards.automatic(m());
    return model ? `Automatic · ${modelLabel(model, cards.models())}` : "Automatic";
  };

  const [writing, setWriting] = createSignal(false);
  // The start the current appearance was written from, so changing it alone writes another.
  let from = "",
    wrote = "";
  const start = () => `${m().source}:${m().words.trim()}`;
  const write = async (now: Making) => {
    const pictures = [
      ...new Set([now.source, ...ROLES.map(({ role }) => now.pictures[role] ?? 0)]),
    ].filter(Boolean);
    const words = [
      now.words.trim(),
      now.name.trim() && `Name: ${now.name.trim()}`,
      now.appearance.trim() && `Current appearance, to improve: ${now.appearance.trim()}`,
    ]
      .filter(Boolean)
      .join("\n");
    const said = await writeCharacter(writer(), words, pictures);
    // Another character may be open by now, and a name typed meanwhile stays.
    if (making()?.run !== now.run) return undefined;
    if (!making()!.name.trim()) change({ name: said.name });
    return said.appearance;
  };
  const go = (to: Step) => {
    const now = m(),
      was = step();
    const given = !!now.source || !!now.words.trim();
    const stale = !now.appearance.trim() || (now.appearance === wrote && from !== start());
    change({ step: to });
    if (was !== "start" || !given || !stale || writing() || !writes()) return;
    from = start();
    setWriting(true);
    // An appearance written from the last start isn't the person's own, so it isn't kept.
    change({ appearance: "" });
    void write({ ...now, appearance: "" })
      .then((appearance) => {
        if (!appearance || making()?.appearance) return;
        wrote = appearance;
        change({ appearance });
      })
      .catch((e: Error) => {
        from = "";
        toast.error(e.message);
      })
      .finally(() => setWriting(false));
  };

  // The text model makes someone up, unlike whoever the description now names.
  const invent = useMutation(() => ({
    mutationFn: async (now: Making) => ({ now, said: await inventCharacter(writer(), now.words) }),
    meta: { inlineError: true },
    onSuccess: ({ now, said }) => {
      // Another character may be open by now, and words typed meanwhile stay.
      if (making()?.run === now.run && making()!.words === now.words)
        change({ words: said.appearance });
    },
  }));

  // The save this opening waits for; one it closed on tells its failure in a notice alone.
  let asking: Making | undefined;
  const [refused, setRefused] = createSignal<Error>();
  const save = useMutation(() => ({
    mutationFn: async (now: Making) => ({
      now,
      saved: await saveCharacter({
        id: now.id,
        input: {
          name: now.name.trim(),
          appearance: now.appearance.trim(),
          ...Object.fromEntries(
            ROLES.map(({ role }) => [role, now.pictures[role] || undefined] as const),
          ),
        },
      }),
    }),
    meta: { inlineError: true },
    onSuccess: ({ now, saved }) => {
      now.onSaved?.(saved);
      // Another character may be open by now, which stays open.
      if (making()?.run === now.run) props.onClose(true);
    },
    onError: (e: Error, now) => {
      if (asking !== now) return void toast.error(`${now.name.trim()} wasn't saved. ${e.message}`);
      setRefused(e);
      if (taken(e)) change({ step: "details" });
    },
  }));
  const failure = () => (save.isPending ? undefined : refused());
  const nameTaken = () => taken(failure());
  const complete = () => !!m().name.trim() && !!m().appearance.trim();
  const close = (ended: boolean) => {
    asking = undefined;
    setRefused(undefined);
    props.onClose(ended);
  };

  // Each opening of the chooser is its own, so what an earlier one waited for doesn't close it.
  const [choosing, setChoosing] = createSignal<{ at: Role | "source" }>();
  const [preview, setPreview] = createSignal<number | null>(null);
  /** The pictures shown together, which one opened from among them pages through. */
  const together = () =>
    last() ? [...new Set(ROLES.flatMap(({ role }) => m().pictures[role] || []))] : undefined;
  // The picture it starts from is their face until another takes its place.
  const put = (at: Role | "source", id: number) => {
    if (at !== "source") return place(at, id);
    const face = m().pictures.face;
    change({
      source: id,
      ...((!face || face === m().source) && { pictures: { ...m().pictures, face: id } }),
    });
  };
  /** How many pictures were sent or picked, and which of them each place holds. */
  let sent = 0;
  const holds: Partial<Record<Role | "source", number>> = {};
  /**
   * Puts a picture that was waited for, the `nth` sent, in the character of `run`, or nowhere if
   * another is open by then or the place holds one sent since.
   */
  const putLate = (run: string, at: Role | "source", id: number, nth: number) => {
    if (making()?.run !== run || nth < (holds[at] ?? 0)) return;
    holds[at] = nth;
    put(at, id);
  };
  const send = (at: Role | "source", file: File) => {
    const { run } = m(),
      nth = ++sent;
    void upload.mutate([file]).then((results) => {
      const image = results?.[0];
      if (image?.media?.kind === "image") putLate(run, at, image.media.id, nth);
      else toast.error(image?.error || "Couldn't add the picture.");
    }, referenceFailed);
  };
  /** Takes what the chooser picks as it was `opened`, unless it has closed by then. */
  const choose = (run: string, opened?: { at: Role | "source" }) => (id: number) => {
    if (!opened || choosing() !== opened) return;
    putLate(run, opened.at, id, ++sent);
    setChoosing(undefined);
  };

  const generateAll = () => {
    const now = m();
    if (!now.source && !now.words.trim()) return;
    const runCards = () => {
      change({ step: "pictures" });
      cards.makeAll();
    };
    if (!writes() || (now.appearance.trim() && (now.appearance !== wrote || from === start()))) {
      runCards();
      return;
    }
    from = start();
    setWriting(true);
    change({ step: "pictures", appearance: "" });
    void write({ ...now, appearance: "" })
      .then((appearance) => {
        const still = making();
        if (still?.run !== now.run || still.ended) return;
        if (appearance && !still.appearance) {
          wrote = appearance;
          change({ appearance });
          flush();
        }
        cards.makeAll();
      })
      .catch((e: Error) => {
        from = "";
        toast.error(e.message);
      })
      .finally(() => setWriting(false));
  };

  return (
    <>
      <Sheet
        open={props.open}
        onOpenChange={(open) => !open && close(false)}
        title={m().id ? "Edit Character" : "New Character"}
        placement="right"
        steps
        footer={
          <DialogFooter
            leading={
              <>
                <Show when={step() === "start" && (m().source || m().words.trim()) && writes()}>
                  <Button
                    variant="secondary"
                    title="Writes the prompt and makes every picture."
                    pending={writing()}
                    onClick={generateAll}
                  >
                    <Icon of={Sparkles} />
                    Make All
                  </Button>
                </Show>
                <Show when={last() && cards.missing().length}>
                  <Button
                    variant="secondary"
                    title={
                      cards.missing().length === 1 ? `Make ${cards.missing()[0]!.label}` : undefined
                    }
                    onClick={cards.makeAll}
                  >
                    <Icon of={Sparkles} />
                    {cards.missing().length === 1 ? "Make" : "Make All"}
                  </Button>
                </Show>
              </>
            }
          >
            <Button variant="tertiary" onClick={() => close(true)}>
              Cancel
            </Button>
            <Show
              when={m().id || last()}
              fallback={
                <Button onClick={() => go(step() === "start" ? "details" : "pictures")}>
                  Next
                </Button>
              }
            >
              <Button
                disabled={!complete()}
                pending={save.isPending || cards.busy()}
                onClick={() => save.mutate((asking = m()))}
              >
                {m().id ? "Save" : "Create"}
              </Button>
            </Show>
          </DialogFooter>
        }
      >
        <div class="space-y-4">
          <Segmented label="Step" class="w-full" value={step()} onChange={go} options={steps()} />
          <Show when={step() !== "details"}>
            <div class="flex items-center justify-between gap-3">
              <span class="label">Model</span>
              <ModelSelect
                label="Model"
                models={cards.models()}
                value={m().model}
                unset={automatic()}
                onChange={(model) => change({ model: model ?? "" })}
              />
            </div>
          </Show>
          <Show when={step() === "start"}>
            <div class="grid grid-cols-[8rem_minmax(0,1fr)] gap-4 md:grid-cols-[12rem_minmax(0,1fr)]">
              <PictureTile
                label="Picture"
                id={m().source}
                onOpen={() => setPreview(m().source)}
                onChoose={() => setChoosing({ at: "source" })}
                onUpload={(file) => send("source", file)}
                onRemove={() => put("source", 0)}
              />
              <div class="space-y-2">
                <TextArea
                  label="Description"
                  value={m().words}
                  onChange={(words) => change({ words })}
                  rows={6}
                  maxLength={2000}
                  placeholder="a retired sailor with a silver beard"
                />
                {/* A picture already says who they are. */}
                <Show when={!m().source}>
                  <Button
                    variant="secondary"
                    size="sm"
                    title="Replaces the description with someone new the text model makes up."
                    pending={invent.isPending}
                    onClick={() => invent.mutate(m())}
                  >
                    <Icon of={Dices} />
                    Randomise
                  </Button>
                  <Show when={invent.error}>
                    <ErrorMessage>{invent.error!.message}</ErrorMessage>
                  </Show>
                </Show>
              </div>
            </div>
          </Show>
          <Show when={step() === "details"}>
            <TextField
              label="Name"
              value={m().name}
              onChange={(name) => {
                change({ name });
                if (nameTaken()) setRefused(undefined);
              }}
              error={nameTaken() ? "Another character has this name." : undefined}
              maxLength={80}
              placeholder={writing() ? "Writing…" : "Mara"}
            />
            <WrittenArea
              label="Appearance"
              value={m().appearance}
              onChange={(appearance) => change({ appearance })}
              rows={5}
              maxLength={2000}
              placeholder={
                writing()
                  ? "Writing…"
                  : "a tall woman in her thirties with short silver hair and green eyes"
              }
              write={writes() ? () => write(m()) : undefined}
              pending={writing()}
              disabled={
                !m().source &&
                !m().name.trim() &&
                !m().appearance.trim() &&
                !m().words.trim() &&
                !ROLES.some(({ role }) => m().pictures[role])
              }
            />
          </Show>
          <Show when={last() && m().adding}>
            {(adding) => (
              <Section title="Add As">
                <FacetChoices
                  title="Add As"
                  required
                  scale
                  value={
                    adding().role && m().pictures[adding().role!] === adding().id
                      ? adding().role!
                      : ""
                  }
                  options={ROLES.map(({ role, label }) => ({ value: role, label }))}
                  onChange={(role) => move(role as Role)}
                />
              </Section>
            )}
          </Show>
          <Show when={last()}>
            <div role="group" aria-label="Pictures" class="grid grid-cols-2 gap-3 md:grid-cols-3">
              <For each={ROLES} keyed={(r) => r.role}>
                {(r) => (
                  <PictureTile
                    label={r().label}
                    id={m().pictures[r().role] ?? 0}
                    running={cards.running(r().role)}
                    waiting={m().queue.includes(r().role)}
                    sheet={r().role === "turnaround" || r().role === "expressions"}
                    job={cards.jobOf(r().role)}
                    onOpen={() => setPreview(m().pictures[r().role]!)}
                    onChoose={() => setChoosing({ at: r().role })}
                    onUpload={(file) => send(r().role, file)}
                    onRemove={() => place(r().role, 0)}
                    onMake={cards.can() ? () => cards.make(r().role) : undefined}
                    onStop={
                      cards.jobOf(r().role)
                        ? () => void cancel.mutate(cards.jobOf(r().role)!.id)
                        : undefined
                    }
                    onUndo={
                      m().before[r().role]
                        ? () => place(r().role, m().before[r().role]!)
                        : undefined
                    }
                  />
                )}
              </For>
            </div>
          </Show>
          <Show when={!nameTaken() && failure()}>
            {(err) => <ErrorMessage>{err().message}</ErrorMessage>}
          </Show>
        </div>
      </Sheet>
      <PictureChooser
        role={
          choosing()?.at === "source"
            ? "Picture"
            : ROLES.find((r) => r.role === choosing()?.at)?.label
        }
        onPick={choose(m().run, choosing())}
        onClose={() => setChoosing(undefined)}
      />
      <ReferencePreview
        id={preview()}
        ids={together()}
        onClose={() => setPreview(null)}
        onDeleted={forget}
      />
    </>
  );
}
