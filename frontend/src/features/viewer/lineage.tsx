import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";

import { aspectOf, thumbUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { ready } from "../../queries/client";
import { useDerived, useVersions } from "../../queries/media";
import { DetailSection as Section } from "../../ui/detail-section";
import { useOpenViewer } from "./link";

const ACTIONS: Record<string, string> = {
  edit: "Edit",
  recreate: "Recreate",
  upscale: "Upscale",
  animate: "Animation",
  fix: "Fix",
  frame: "Frame",
};

/** What changed from the parent: the action plus any setting that differs. */
function changes(m: StoreMedia, parent: StoreMedia) {
  const a = { ...m.settings, aspect: aspectOf(m) },
    b = { ...parent.settings, aspect: aspectOf(parent) },
    out = [m.action ? (ACTIONS[m.action] ?? m.action) : "New version"];
  if (m.model !== parent.model) out.push(`model ${parent.modelName} → ${m.modelName}`);
  for (const k of ["steps", "guidance", "seed", "aspect"] as const)
    if (a[k] !== undefined && a[k] !== b[k]) out.push(`${k} ${b[k] ?? "–"} → ${a[k]}`);
  if (m.prompt !== parent.prompt && m.action !== "upscale") out.push("prompt changed");
  if (m.width !== parent.width)
    out.push(`${parent.width}×${parent.height} → ${m.width}×${m.height}`);
  return out.join(" · ");
}

/** Where the item came from: its origin rows, then the original, parents, this, its versions and what was made from it. */
export function Lineage(props: { item: StoreMedia; children: JSX.Element }) {
  const openViewer = useOpenViewer();
  const versions = useVersions(() => props.item.id),
    derived = useDerived(() => props.item.id);
  const all = () => {
    const list = [...(ready(versions) ?? [])];
    for (const d of ready(derived) ?? []) if (!list.some((x) => x.id === d.id)) list.push(d);
    return list;
  };
  const role = (m: StoreMedia) =>
    m.id === props.item.id
      ? "This"
      : !m.parentId
        ? "Original"
        : m.id === props.item.parentId
          ? "Parent"
          : m.parentId === props.item.id
            ? "Made From This"
            : "Version";
  const parentOf = (m: StoreMedia) => all().find((x) => x.id === m.parentId);
  return (
    <Section title="Origin">
      {props.children}
      <Show when={all().length > 1}>
        <ol class="mt-2 space-y-1">
          <For each={all()}>
            {(m) => (
              <li>
                <button
                  type="button"
                  onClick={() => openViewer(m)}
                  class={[
                    "flex w-full items-center gap-3 rounded-md p-1.5 text-left hover:bg-default",
                    { "bg-default": m.id === props.item.id },
                  ]}
                >
                  <img src={thumbUrl(m)} alt="" class="size-10 shrink-0 rounded-sm object-cover" />
                  <span class="min-w-0 text-sm">
                    <span class="block truncate font-medium">{role(m)}</span>
                    <span class="block truncate text-xs text-muted">
                      {parentOf(m) ? changes(m, parentOf(m)!) : m.title}
                    </span>
                  </span>
                </button>
              </li>
            )}
          </For>
        </ol>
      </Show>
    </Section>
  );
}
