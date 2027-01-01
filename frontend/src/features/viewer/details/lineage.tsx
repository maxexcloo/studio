import { createEffect, createMemo, createSignal, For, Show } from "solid-js";

import { placeholderOf, thumbUrl } from "../../../api/media";
import type { StoreMedia } from "../../../api/types.gen";
import { useOpenViewer } from "../../../app/viewer/viewer-link";
import { named } from "../../../data/models/models";
import { follow } from "../../../lib/history/link";
import { reducedMotion } from "../../../lib/screen/motion";
import { ready } from "../../../queries/client/client";
import { cachedMedia, useItems } from "../../../queries/media/media";
import { Poster } from "../../../ui/media/tile-media";
import { DetailSection as Section } from "../../../ui/rows/detail-section";
import { Row } from "../../../ui/rows/row";
import { plainModelName, referencesOf } from "../../items/facts/facts";
import { originOf } from "../../items/facts/origins";
import { change } from "./lineage-change";
import { OriginRows } from "./origin-rows";
import { useDerived, useVersions } from "./queries";

/** How an original came about: "Composer · Krea 2", without a model nothing names any more. */
const made = (m: StoreMedia) =>
  [originOf(m), plainModelName(named(m.model, m.modelName) ?? "")].filter(Boolean).join(" · ");

type Node = { m: StoreMedia; depth: number; note: string };
/** A thumbnail's item: a reference is known only by its ID. */
type Thumb = {
  m: Pick<StoreMedia, "id" | "kind"> & Partial<StoreMedia>;
  depth: number;
  note: string;
};

/** The family in tree order from the original: each item, then what was made from it, oldest first. */
function tree(family: StoreMedia[]) {
  const byId = new Map(family.map((m) => [m.id, m]));
  const children = new Map<number, StoreMedia[]>();
  for (const m of family) {
    const key = m.parentId && byId.has(m.parentId) ? m.parentId : 0;
    children.set(key, [...(children.get(key) ?? []), m]);
  }
  const out: Node[] = [];
  const walk = (id: number, depth: number) => {
    for (const m of children.get(id) ?? []) {
      const parent = m.parentId ? byId.get(m.parentId) : undefined;
      out.push({ m, depth, note: parent ? change(m, parent) : made(m) });
      walk(m.id, depth + 1);
    }
  };
  walk(0, 0);
  // Generations show only where versions branch below the original; a line or a fan reads in order.
  const branched =
    [...children].some(([id, list]) => id && list.length > 1) && out.some((n) => n.depth > 1);
  return branched ? out : out.map((n) => ({ ...n, depth: 0 }));
}

/**
 * Thumbnails that scroll sideways within themselves, in a fixed order; the current one is ringed
 * and brought into view, without moving anything else, only when it is out of sight.
 */
function Thumbs(props: {
  nodes: Thumb[];
  current?: number;
  label: (i: number) => string;
  /** Told as a picture fails, and whether it has been given up on. */
  onBroken?: (id: number, last: boolean) => void;
}) {
  const openViewer = useOpenViewer();
  let el!: HTMLDivElement,
    smooth = false;
  createEffect(
    () => props.nodes.findIndex((n) => n.m.id === props.current),
    (i) => {
      const thumb = el.children[i] as HTMLElement | undefined;
      if (thumb) {
        const left = thumb.offsetLeft,
          right = left + thumb.offsetWidth;
        const to =
          left < el.scrollLeft
            ? left - 4
            : right > el.scrollLeft + el.clientWidth
              ? right - el.clientWidth + 4
              : undefined;
        if (to !== undefined)
          el.scrollTo({
            left: to,
            behavior: smooth && !reducedMotion.matches ? "smooth" : "instant",
          });
      }
      smooth = true;
    },
  );
  return (
    <div
      ref={el}
      class="relative flex items-start gap-1 overflow-x-auto overscroll-x-contain p-0.5 pb-1"
    >
      <For each={props.nodes} keyed={(n) => n.m.id}>
        {(n, i) => (
          <a
            href={openViewer.href(n().m)}
            onClick={(e) => follow(e, () => n().m.id !== props.current && openViewer(n().m))}
            draggable="false"
            aria-label={props.label(i())}
            aria-current={n().m.id === props.current ? "true" : undefined}
            title={n().note}
            class={[
              "relative size-12 shrink-0 overflow-hidden rounded-sm bg-default outline-none focus-visible:status-focused-field",
              n().m.id === props.current ? "ring-2 ring-focus" : "ring-1 ring-border ring-inset",
            ]}
            style={{
              background: placeholderOf(n().m),
              "margin-top": `${Math.min(n().depth, 3) * 4}px`,
            }}
          >
            <Poster src={thumbUrl(n().m)} onFail={(last) => props.onBroken?.(n().m.id, last)} />
          </a>
        )}
      </For>
    </div>
  );
}

/** One step on the way from the original to this item, with what it changed. */
function Step(props: { m: StoreMedia; label: string; note: string; current?: boolean }) {
  const openViewer = useOpenViewer();
  return (
    <a
      href={openViewer.href(props.m)}
      onClick={(e) => follow(e, () => !props.current && openViewer(props.m))}
      draggable="false"
      aria-current={props.current ? "true" : undefined}
      class={[
        "flex w-full items-center gap-3 rounded-md p-1.5 text-left",
        props.current ? "bg-default" : "hover:bg-default",
      ]}
    >
      <span
        class="relative size-10 shrink-0 overflow-hidden rounded-sm bg-default"
        style={{ background: placeholderOf(props.m) }}
      >
        <Poster src={thumbUrl(props.m)} />
      </span>
      <span class="min-w-0 text-sm">
        <span class="block truncate font-medium">{props.label}</span>
        <span class="block truncate text-xs text-muted" title={props.note}>
          {props.note}
        </span>
      </span>
    </a>
  );
}

/**
 * The item's versions: the whole family in one strip from the original, which keeps its order and
 * place as the viewer steps through it, then the way from the original through the parent to this,
 * then where the item came from. While another family loads, the last one stays.
 */
export function Lineage(props: { item: StoreMedia }) {
  const versions = useVersions(() => props.item.id);
  const view = createMemo<ReturnType<typeof tree> | undefined>((last) => {
    if (versions.isError) return undefined;
    const family = versions.isSuccess ? versions.data : undefined;
    return family?.some((m) => m.id === props.item.id) ? tree(family) : last;
  });
  const node = (id?: number) => view()?.find((n) => n.m.id === id);
  const steps = () => {
    const v = view()!,
      here = node(props.item.id),
      root = v[0];
    if (!here || here === root) return [{ ...root, label: "Original" }];
    const parent = node(here.m.parentId);
    return [
      { ...root, label: "Original" },
      ...(parent && parent !== root ? [{ ...parent, label: "Parent" }] : []),
      { ...here, label: "This" },
    ];
  };
  const many = () => (view()?.length ?? 0) > 1;
  return (
    <Section title={many() ? `Versions · ${view()!.length}` : "Origin"}>
      <Show when={many()}>
        <Thumbs
          nodes={view()!}
          current={props.item.id}
          label={(i) => (i ? `Show Version ${i}` : "Show Original")}
        />
        <div class="my-2 space-y-1">
          <For each={steps()} keyed={(s) => s.label}>
            {(s) => (
              <Step
                m={s().m}
                label={s().label}
                note={s().note}
                current={s().m.id === props.item.id}
              />
            )}
          </For>
        </div>
      </Show>
      <div class="divide-y divide-separator/40">
        <Show when={versions.isPending && !many()}>
          <Row dense label="Versions">
            Loading…
          </Row>
        </Show>
        <OriginRows item={props.item} />
        <MadeFrom item={props.item} />
        <UsedIn item={props.item} />
      </div>
    </Section>
  );
}

const roleKind = (role: string): "image" | "video" | "audio" =>
  role === "Clip" || role === "Sound"
    ? "video"
    : role === "Song" || role === "Voice"
      ? "audio"
      : "image";

/** The pictures, frames and sounds the item took, each named by how it was used. */
function MadeFrom(props: { item: StoreMedia }) {
  // A deleted reference drops rather than showing a broken picture.
  const [broken, setBroken] = createSignal<number[]>([]);
  const groups = createMemo(() => referencesOf(props.item));
  const ids = createMemo(() => groups().flatMap((g) => g.ids));
  const fetched = useItems(ids);
  const byId = createMemo(() => new Map((ready(fetched) ?? []).map((m) => [m.id, m])));
  // One the lookup doesn't know goes at once; any other only once its picture is given up on.
  const drop = (id: number, last: boolean) =>
    (last || (ready(fetched) && !byId().has(id))) && setBroken((ids) => [...ids, id]);
  const nodes = () =>
    groups().flatMap((g) =>
      g.ids
        .filter((id) => !broken().includes(id))
        .map((id) => ({
          m: byId().get(id) ?? cachedMedia(id) ?? { id, kind: roleKind(g.role) },
          depth: 0,
          note: g.role,
        })),
    );
  return (
    <Show when={nodes().length}>
      <Row dense label="Made From">
        <Thumbs nodes={nodes()} label={(i) => `Show ${nodes()[i]!.note}`} onBroken={drop} />
      </Row>
    </Show>
  );
}

/** What took the item as a reference without being made from it, which its versions don't hold. */
function UsedIn(props: { item: StoreMedia }) {
  const derived = useDerived(() => props.item.id);
  const nodes = () =>
    (derived.isSuccess ? derived.data : []).map((m) => ({ m, depth: 0, note: made(m) }));
  return (
    <Show when={nodes().length}>
      <Row dense label="Used In">
        <Thumbs nodes={nodes()} label={(i) => `Show Result ${i + 1}`} />
      </Row>
    </Show>
  );
}
