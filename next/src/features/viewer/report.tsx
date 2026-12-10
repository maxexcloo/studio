import { ScanSearch } from "lucide";
import { createSignal, For, Show } from "solid-js";
import { toast } from "solid-sonner";
import type { StoreMedia } from "studio-web/types";

import { paramsOf } from "../../api/media";
import { useSubmit } from "../../queries/jobs";
import { useInspect, useRating } from "../../queries/media";
import { useVisionModel } from "../../queries/models";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Modal } from "../../ui/modal";
import { dataTrue } from "../../ui/state";
import { TextField } from "../../ui/text-field";
import { noop } from "../gallery/actions";
import { ItemDialogs } from "../gallery/dialogs";
import { UpscaleCompare } from "./upscale";

/** Each reason and the fix it asks for when run again (American English, for the model). */
const REASONS: Record<string, string> = {
  Anatomy: "correct anatomy and proportions",
  Artefacts: "clean, free of artifacts and noise",
  Face: "a natural, well-formed face",
  Hands: "natural hands with five fingers",
  Text: "legible, correctly spelled text",
  "Wrong Subject": "exactly the subject described",
};

const [reporting, setReporting] = createSignal<StoreMedia>();
/** Opens Report for an item: reasons that fix and rerun, and Inspect Image. */
export const openReport = (m: StoreMedia) => setReporting(m);

/** Mounted once by the shell: Report and the other item dialogs, so they outlive the menus that open them. */
export function ReportDialog() {
  return (
    <>
      <Show when={reporting()}>{(m) => <Report item={m()} onClose={() => setReporting()} />}</Show>
      <ItemDialogs />
      <UpscaleCompare />
    </>
  );
}

function Report(props: { item: StoreMedia; onClose: () => void }) {
  const rating = useRating(),
    submit = useSubmit(),
    inspect = useInspect(),
    vision = useVisionModel();
  const [reason, setReason] = createSignal("", { ownedWrite: true });
  const [other, setOther] = createSignal("", { ownedWrite: true });
  const issue = () => (reason() === "Other" ? other().trim() : reason());
  const send = (fix: boolean) => {
    const m = props.item;
    rating.report(m, issue());
    if (fix) {
      const p = paramsOf(m),
        want = REASONS[reason()] ?? other().trim();
      submit.mutate({
        kind: m.kind,
        model: m.model,
        parentId: m.id,
        action: "fix",
        request: {
          prompt: `${m.prompt}, ${want}`,
          aspectRatio: p.aspectRatio ?? "",
          steps: p.steps ?? 0,
          count: 1,
        },
      });
    }
    toast(fix ? "Reported · Running Again" : "Reported");
    props.onClose();
  };
  const look = () =>
    inspect.mutate(props.item.id).then((r) => {
      if (r.issue && r.issue in REASONS) setReason(r.issue);
    }, noop);
  const chip = "toggle-button toggle-button--default rounded-full!";
  return (
    <Modal
      open
      onOpenChange={(o) => !o && props.onClose()}
      title="Report"
      class="w-[min(30rem,calc(100vw-2rem))]"
    >
      <div class="space-y-4 px-6 pb-5">
        <p class="text-sm text-muted">
          What's wrong with {props.item.title}? Studio learns from reports and can fix it on another
          run.
        </p>
        <div role="radiogroup" aria-label="Reason" class="flex flex-wrap gap-2">
          <For each={[...Object.keys(REASONS), "Other"]}>
            {(r) => (
              <button
                type="button"
                role="radio"
                aria-checked={reason() === r ? "true" : "false"}
                data-selected={dataTrue(reason() === r)}
                class={chip}
                onClick={() => setReason(r)}
              >
                {r === "Other" ? "Other Issue…" : r}
              </button>
            )}
          </For>
        </div>
        <Show when={reason() === "Other"}>
          <TextField
            label="Issue"
            hideLabel
            value={other()}
            onChange={setOther}
            placeholder="Describe the issue"
            class="[&_input]:text-base md:[&_input]:text-sm"
          />
        </Show>
        <div class="flex items-center gap-2 rounded-lg bg-default px-3 py-2 text-sm">
          <Show
            when={inspect.data}
            fallback={<span class="flex-1 text-muted">A vision model can look for the issue.</span>}
          >
            {(r) => (
              <span class="flex-1">
                {r().issue ? (
                  <>
                    <b class="font-medium">{r().issue}: </b>
                    {r().reason}
                  </>
                ) : (
                  r().reason
                )}
              </span>
            )}
          </Show>
          <Button
            size="sm"
            variant="ghost"
            onClick={look}
            disabled={!vision() || inspect.isPending}
          >
            <Show when={inspect.isPending} fallback={<Icon of={ScanSearch} />}>
              <Spinner />
            </Show>
            Inspect Image
          </Button>
        </div>
        <div class="flex flex-wrap justify-end gap-2">
          <Button variant="tertiary" disabled={!issue()} onClick={() => send(false)}>
            Report Only
          </Button>
          <Button disabled={!issue() || !props.item.prompt} onClick={() => send(true)}>
            Fix and Run Again
          </Button>
        </div>
      </div>
    </Modal>
  );
}
