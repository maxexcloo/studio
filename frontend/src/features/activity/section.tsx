import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, For, Show, untrack } from "solid-js";

import { useMove } from "../../queries/jobs";
import { Count, Group, GroupHeader } from "../../ui/group";
import { createReorder, Grip, type Drag } from "../../ui/reorder";
import { Reveal } from "../../ui/reveal";
import {
  BUCKET_LABELS,
  placedBlock,
  type Bucket,
  type BucketGroup,
  type SectionGroup,
} from "./model";
import type { RowContext } from "./rows";
import { arranged, reslotted, sameKeys, saveView, view } from "./view";

/** A header's grip, over those of the rows beneath, which their `⋯` follows; a touch screen's taller one takes the header's own padding. */
const HeaderGrip = (props: { drag: Drag }) => (
  <div class="-my-2 flex shrink-0 items-center mr-12 max-md:mr-[--spacing(11)]">
    <Grip drag={props.drag} />
  </div>
);

/**
 * A section's box: its header, then its jobs under a heading for each kind where there are several.
 * Moving a heading in Waiting moves its jobs in the queue; elsewhere it changes only the order shown.
 */
export function SectionBox(props: {
  section: SectionGroup;
  ctx: RowContext;
  drag?: Drag;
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
      title={name()}
      note={props.section.jobs}
      action={
        <>
          {props.action}
          <Show when={props.drag}>{(drag) => <HeaderGrip drag={drag()} />}</Show>
        </>
      }
    >
      <div data-reorder class="divide-y divide-separator">
        <For each={buckets()} keyed={(b) => b.bucket}>
          {(bucket) => {
            const key = () => `${name()} ${bucket().bucket}`;
            const open = () => !headed() || !props.ctx.folded(key());
            const moves = () => keys().length > 1 && keys().includes(bucket().bucket);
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
                    action={
                      <Show when={moves()}>
                        <HeaderGrip drag={drag} />
                      </Show>
                    }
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
