import { useMutation } from "@tanstack/solid-query";
import { createEffect, createSignal, For, Show } from "solid-js";

import { api } from "../../../api/client";
import { mediaLabel, shown, thumbUrl } from "../../../api/media";
import type { StoreMedia } from "../../../api/types.gen";
import { duration } from "../../../lib/values/format";
import { noop } from "../../../queries/client/client";
import { Button } from "../../../ui/buttons/button";
import { DialogFooter, Modal } from "../../../ui/layers/modal";
import { ErrorMessage } from "../../../ui/marks/error-message";
import { RecordRow } from "../../../ui/rows/group";
import { createReorder, Grip, MoveButtons } from "../../../ui/rows/reorder";
import { joinOpen, setJoinOpen } from "./dialogs";

/** Join Clips: the chosen clips in playing order, to rearrange before they become one new video. */
export function JoinClips(props: { clips: StoreMedia[]; done: () => void }) {
  const join = useJoinClips();
  const [clips, setClips] = createSignal(() => props.clips);
  const ids = () => clips().map((m) => String(m.id));
  const arrange = (order: string[]) => {
    setClips(order.map((id) => props.clips.find((m) => String(m.id) === id)!));
    reorder.reset();
  };
  const reorder = createReorder(ids, () => true, arrange);
  const rows = () =>
    (reorder.order() ?? ids()).map((id) => props.clips.find((m) => String(m.id) === id)!);
  const swap = (at: number, to: number) => {
    const order = ids();
    order.splice(to, 0, ...order.splice(at, 1));
    arrange(order);
  };
  // An earlier failure doesn't show on the next opening.
  createEffect(joinOpen, (open) => void (open && !join.isPending && join.reset()));
  const run = () => {
    const { done } = props;
    void join.mutate(clips().map((m) => m.id)).then(() => {
      done();
      setJoinOpen(false);
    }, noop);
  };
  return (
    <Modal
      open={joinOpen()}
      onOpenChange={setJoinOpen}
      title="Join Clips"
      size="lg"
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={() => setJoinOpen(false)}>
            Cancel
          </Button>
          <Button pending={join.isPending} onClick={run}>
            Join
          </Button>
        </DialogFooter>
      }
    >
      <div role="list" aria-label="Clips" data-reorder class="divide-y divide-separator">
        <For each={rows()} keyed={(m) => m.id}>
          {(m, i) => (
            <div role="listitem" data-order={i()}>
              <RecordRow
                name={mediaLabel(m())}
                oneLine
                meta={duration(m().duration)}
                cover={thumbUrl(shown(m()))}
                trailing={
                  <div class="flex shrink-0 items-center">
                    <MoveButtons
                      label="Clip"
                      move={{
                        canUp: i() > 0,
                        canDown: i() < rows().length - 1,
                        onUp: () => swap(i(), i() - 1),
                        onDown: () => swap(i(), i() + 1),
                      }}
                    />
                    <Grip drag={reorder.drag(String(m().id))} />
                  </div>
                }
              />
            </div>
          )}
        </For>
      </div>
      <Show when={join.error}>{(e) => <ErrorMessage>{e().message}</ErrorMessage>}</Show>
    </Modal>
  );
}

/** Joins clips, in order, into one new video. */
const useJoinClips = () =>
  useMutation(() => ({
    mutationFn: (ids: number[]) => api.request("POST /api/media/join", { body: { ids } }),
    meta: { inlineError: true },
  }));
