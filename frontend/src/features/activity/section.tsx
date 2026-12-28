import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, For, Show, untrack } from "solid-js";

import { useMove } from "../../queries/jobs";
import { Group, GroupHeader } from "../../ui/group";
import { createReorder, Grip, MoveButtons, type Drag, type MoveActions } from "../../ui/reorder";
import { Reveal } from "../../ui/reveal";
import {
  BUCKET_LABELS,
  placedBlock,
  type Bucket,
  type BucketGroup,
  type SectionGroup,
} from "./model";
import type { RowContext } from "./rows";
import { arranged, reslotted, sameKeys, saveView, stepMoves, view } from "./view";

const Count = (props: { of: number }) => (
  <>
    {" "}
    <span class="ml-0.5 font-normal text-muted tabular-nums">{props.of}</span>
  </>
);

/** A header's arrows and grip; a touch screen's taller grip takes the header's own padding. */
const Moves = (props: { label: string; drag?: Drag; move?: MoveActions }) => (
  <Show when={props.move}>
    <div class="-my-2 flex shrink-0 items-center">
      <MoveButtons label={props.label} move={props.move} />
      <Show when={props.drag}>{(drag) => <Grip drag={drag()} />}</Show>
    </div>
  </Show>
);

/**
 * A section's box: its header, then its jobs under a heading for each kind where there are several.
 * Moving a heading in Waiting moves its jobs in the queue; elsewhere it changes only the order shown.
 */
export function SectionBox(props: {
  section: SectionGroup;
  ctx: RowContext;
  drag?: Drag;
  move?: MoveActions;
  action?: JSX.Element;
  children: (bucket: () => BucketGroup) => JSX.Element;
}) {
  const move = useMove();
  const name = () => props.section.section;
  const waiting = () => name() === "Waiting";
  // Dream waits behind everything else, so its heading stays last there.
  const keys = createMemo(
    () =>
      arranged(props.section.buckets, (b) => b.bucket, waiting() ? [] : view.buckets[name()])
        .filter((b) => !waiting() || !b.dream)
        .map((b) => b.bucket),
    { equals: sameKeys },
  );
  const waitingIn = (key: string) =>
    props.section.buckets.find((b) => b.bucket === key)?.waitingIds ?? [];
  const drop = (order: string[], key: string) => {
    if (!waiting()) {
      const rest = (Object.keys(BUCKET_LABELS) as Bucket[]).filter((b) => !keys().includes(b));
      const all = view.buckets[name()] ?? [...keys(), ...rest];
      saveView({ buckets: { ...view.buckets, [name()]: reslotted(all, order as Bucket[]) } });
      reorder.reset();
      return;
    }
    const at = keys().indexOf(key as Bucket),
      to = order.indexOf(key);
    if (to === at) return;
    const target = waitingIn(keys()[to]!);
    move
      .mutate(
        placedBlock(
          props.ctx.line,
          waitingIn(key),
          to < at ? { before: target } : { after: target },
        ),
      )
      .catch(reorder.reset);
  };
  const reorder = createReorder(keys, () => true, drop);
  createEffect(keys, () => reorder.reset());
  const buckets = createMemo(() =>
    arranged(props.section.buckets, (b) => b.bucket, reorder.order() ?? keys()),
  );
  const headed = () => props.section.buckets.length > 1 || props.section.buckets[0]?.dream;
  return (
    <Group
      collapsible
      open={!props.ctx.folded(name())}
      onToggle={() => props.ctx.fold(name())}
      title={
        <>
          {name()}
          <Count of={props.section.jobs} />
        </>
      }
      action={
        <>
          {props.action}
          <Moves label={name()} drag={props.drag} move={props.move} />
        </>
      }
    >
      <div data-reorder class="divide-y divide-separator">
        <For each={buckets()} keyed={(b) => b.bucket}>
          {(bucket) => {
            const key = () => `${name()} ${bucket().bucket}`;
            const open = () => !headed() || !props.ctx.folded(key());
            const moves = () => stepMoves(keys(), bucket().bucket, drop);
            const drag = reorder.drag(untrack(() => bucket().bucket));
            return (
              <div data-order={moves() ? drag.at() : undefined}>
                <Show when={headed()}>
                  <GroupHeader
                    open={open()}
                    onToggle={() => props.ctx.fold(key())}
                    title={
                      <span class="text-xs tracking-wide text-muted uppercase">
                        {bucket().label}
                        <Count of={bucket().jobs} />
                      </span>
                    }
                    action={<Moves label={bucket().label} drag={drag} move={moves()} />}
                  />
                </Show>
                <Reveal when={open()}>
                  <div
                    data-reorder
                    class={["divide-y divide-separator", headed() && "border-t border-separator"]}
                  >
                    {props.children(bucket)}
                  </div>
                </Reveal>
              </div>
            );
          }}
        </For>
      </div>
    </Group>
  );
}
