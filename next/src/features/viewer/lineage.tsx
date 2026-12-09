import { useNavigate } from "@solidjs/router";
import { For, Show } from "solid-js";

import { paramsOf, placeholder, thumbUrl, type Media } from "../../api/media";
import { useDerived, useVersions } from "../../queries/media";
import { viewerPath } from "./link";
import { Section, ready } from "./rows";

const ACTIONS: Record<string, string> = {
  edit: "Edit",
  recreate: "Recreate",
  upscale: "Upscale",
  animate: "Animation",
  fix: "Fix",
  frame: "Frame",
};

/** What changed from the parent: the action plus any setting that differs. */
function changes(m: Media, parent: Media) {
  const a = paramsOf(m),
    b = paramsOf(parent),
    out = [m.action ? (ACTIONS[m.action] ?? m.action) : "New version"];
  if (m.model !== parent.model) out.push(`model ${parent.model} → ${m.model}`);
  for (const k of ["steps", "guidance", "seed", "aspectRatio"] as const)
    if (a[k] !== undefined && a[k] !== b[k])
      out.push(`${k === "aspectRatio" ? "aspect" : k} ${b[k] ?? "–"} → ${a[k]}`);
  if (m.prompt !== parent.prompt && m.action !== "upscale") out.push("prompt changed");
  if (m.width !== parent.width)
    out.push(`${parent.width}×${parent.height} → ${m.width}×${m.height}`);
  return out.join(" · ");
}

/** The lineage rail: original, parents, this, its versions and what was made from it. */
export function Lineage(props: { item: Media }) {
  const navigate = useNavigate();
  const versions = useVersions(() => props.item.id),
    derived = useDerived(() => props.item.id);
  const all = () => {
    const list = [...(ready(versions) ?? [])];
    for (const d of ready(derived) ?? []) if (!list.some((x) => x.id === d.id)) list.push(d);
    return list;
  };
  const role = (m: Media) =>
    m.id === props.item.id
      ? "This"
      : !m.parentId
        ? "Original"
        : m.id === props.item.parentId
          ? "Parent"
          : m.parentId === props.item.id
            ? "Made From This"
            : "Version";
  const parentOf = (m: Media) => all().find((x) => x.id === m.parentId);
  return (
    <Show when={all().length > 1}>
      <Section title="Lineage">
        <ol class="space-y-1">
          <For each={all()}>
            {(m) => (
              <li>
                <button
                  type="button"
                  onClick={() => navigate(viewerPath(m))}
                  class={[
                    "flex w-full items-center gap-3 rounded-md p-1.5 text-left hover:bg-default",
                    { "bg-default": m.id === props.item.id },
                  ]}
                >
                  <img
                    src={thumbUrl(m)}
                    alt=""
                    class="size-10 shrink-0 rounded-sm bg-cover object-cover"
                    style={{ "background-image": `url(${placeholder(m)})` }}
                  />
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
      </Section>
    </Show>
  );
}
