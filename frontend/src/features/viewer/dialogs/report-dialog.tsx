import { useMutation } from "@tanstack/solid-query";
import { ScanSearch } from "lucide";
import { createEffect, createSignal, Show } from "solid-js";

import { api } from "../../../api/client";
import type { StoreMedia } from "../../../api/types.gen";
import { collate } from "../../../lib/lists/sort";
import { closeThen, noop, ready } from "../../../queries/client/client";
import { useRating } from "../../../queries/media/media";
import { useReadsImages } from "../../../queries/models/assistant";
import { useMediaModels } from "../../../queries/models/models";
import { Button } from "../../../ui/buttons/button";
import { Chips } from "../../../ui/buttons/chips";
import { TextField } from "../../../ui/fields/text-field";
import { DialogFooter, Modal } from "../../../ui/layers/modal";
import { Spinner } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import { toast } from "../../../ui/notices/toast";
import { askedFor, shortened, stepped } from "../../composer/draft/prompt-steps";
import { useItemJobs } from "../../items/runs/item-jobs";

const PICTURE = {
  Anatomy: "correct anatomy and proportions",
  Artefacts: "clean, free of artifacts and noise",
  Face: "a natural, well-formed face",
  Hands: "natural hands with five fingers",
  Pose: "people posed and placed as a real body could be",
  "Wrong Subject": "exactly the subject described",
};
/** Each kind's reasons and the fix each asks for when run again (American English, for the model).
 * Dream reads a report's reasons by these names (dream/proposals/rules.go). */
const REASONS: Record<string, Record<string, string>> = {
  image: { ...PICTURE, Text: "legible, correctly spelled text" },
  video: {
    ...PICTURE,
    Flicker: "stable frames without flicker",
    Motion: "smooth, natural motion",
  },
  audio: {
    "Cut Off": "a complete ending without abrupt cuts",
    Lyrics: "lyrics sung clearly and correctly",
    Noise: "clean audio without noise or distortion",
    Voice: "a clear, natural voice",
    "Wrong Style": "exactly the style described",
  },
};
const OTHER = "Other Issue…";

/** Report, loaded when it first opens. */
export default function Report(props: { item: StoreMedia; open: boolean; onClose: () => void }) {
  const rating = useRating(),
    { again } = useItemJobs({}),
    inspect = useInspect(),
    models = useMediaModels(),
    reads = useReadsImages();
  const [chosen, setChosen] = createSignal<string[]>([]);
  const [other, setOther] = createSignal("");
  // A like comes off the moment Report opens, and returns if nothing is reported.
  let liked = false;
  const close = () => {
    const { item } = props,
      relike = liked;
    liked = false;
    closeThen(props.onClose, () => {
      if (relike) rating.star({ ...item, verdict: "neutral" });
    });
  };
  // Each opening starts afresh.
  createEffect(
    () => props.open,
    (o) => {
      if (!o) return;
      setChosen([]);
      setOther("");
      inspect.reset();
      liked = props.item.verdict === "star" && !rating.held(props.item);
      if (liked) rating.star(props.item);
    },
  );
  const reasons = () => REASONS[props.item.kind] ?? REASONS.image;
  const options = () => [...Object.keys(reasons()).sort(collate), OTHER];
  // What is chosen in the order shown, by name or as the fix it asks for, and Other in its own words.
  const said = (fixes?: Record<string, string>) =>
    options()
      .filter((r) => chosen().includes(r))
      .map((r) => (r === OTHER ? other().trim() : (fixes?.[r] ?? r)))
      .filter(Boolean)
      .join(", ");
  const issue = () => said();
  const send = (fix: boolean) => {
    const m = props.item,
      found = issue(),
      want = said(reasons());
    liked = false;
    toast(fix ? "Reported · running again" : "Reported");
    closeThen(props.onClose, () => request(m, found, fix ? want : undefined));
  };
  /** Reports the item and, given what to fix, runs it again. */
  const request = (m: StoreMedia, found: string, want?: string) => {
    rating.report(m, found);
    if (want !== undefined) {
      // A clip's prompt is its words, so its fix goes in its instructions where the model takes
      // them, and it is otherwise another take. The rest keep their seed and settings, so the fix
      // changes only what was reported.
      if (m.kind !== "audio")
        void again(
          m,
          {
            change: want,
            // Studio fills the last step's words in, as it adds the fix to the prompt.
            history: stepped(
              {
                prompt: m.prompt,
                negative: m.settings.negative ?? "",
                history: askedFor(m.prompt, m.settings.negative),
              },
              { step: "fixed", detail: shortened(want) },
              {},
            ),
            seed: m.settings.seed,
            count: 1,
          },
          m.model,
        );
      else if (models.loaded("audio").find((x) => x.id === m.model)?.caps.instructions)
        void again(
          m,
          {
            instructions: [m.settings.instructions, want].filter(Boolean).join(", "),
            seed: m.settings.seed,
          },
          m.model,
        );
      else void again(m, {}, m.model);
    }
  };
  const look = () =>
    inspect.mutate(props.item.id).then((r) => {
      if (!r.issue) return;
      // A finding that isn't one of the reasons is reported in its own words.
      const known = r.issue in reasons();
      if (!known) setOther(r.issue);
      const add = known ? r.issue : OTHER;
      if (!chosen().includes(add)) setChosen([...chosen(), add]);
    }, noop);
  return (
    <Modal
      open={props.open}
      onOpenChange={(o) => !o && close()}
      title="Report"
      size="lg"
      footer={
        <DialogFooter
          leading={
            <Button variant="secondary" disabled={!issue()} onClick={() => send(false)}>
              Report Only
            </Button>
          }
        >
          <Button variant="tertiary" onClick={close}>
            Cancel
          </Button>
          <Button disabled={!issue() || !props.item.prompt} onClick={() => send(true)}>
            Fix & Run Again
          </Button>
        </DialogFooter>
      }
    >
      <div class="space-y-4">
        <p class="text-sm text-muted">
          What's wrong with {props.item.title || `this ${props.item.kind}`}? Studio learns from
          reports and can fix it on another run.
        </p>
        <Chips label="Reasons" value={chosen()} onChange={setChosen} options={options()} />
        <Show when={chosen().includes(OTHER)}>
          <TextField
            label="Issue"
            hideLabel
            value={other()}
            onChange={setOther}
            placeholder="Describe the issue"
          />
        </Show>
        <Show when={ready(reads) && props.item.kind === "image"}>
          <div class="flex items-center gap-2 rounded-lg bg-default px-3 py-2 text-sm">
            <Show
              when={inspect.data}
              fallback={
                <span class="flex-1 text-muted">A vision model can look for the issue.</span>
              }
            >
              {(r) => <span class="flex-1">{r().issue ?? r().reason}</span>}
            </Show>
            <Button size="sm" variant="ghost" onClick={look} disabled={inspect.isPending}>
              <Show when={inspect.isPending} fallback={<Icon of={ScanSearch} />}>
                <Spinner />
              </Show>
              Inspect Image
            </Button>
          </div>
        </Show>
      </div>
    </Modal>
  );
}

/** Inspect Image, with the assistant's vision model; offer it only while `useReadsImages` says one reads images. */
const useInspect = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("POST /api/assistant/inspect", { body: { mediaId: id } }),
  }));
