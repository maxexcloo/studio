import { useNavigate } from "@solidjs/router";
import { Check, Copy, PenLine } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { paramsOf, placeholder, thumbUrl, type Media } from "../../api/media";
import { copy } from "../../lib/clipboard";
import { bytes, dateTime, duration } from "../../lib/format";
import { useComparisons } from "../../queries/compare";
import { useDerived, useVersions } from "../../queries/media";
import { CLOUD_NAMES, modelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { openRename } from "../gallery/dialogs";
import { choose, setTransient } from "../gallery/state";
import { viewerPath } from "./link";

const ready = <T,>(q: { isSuccess: boolean; data: T | undefined }) =>
  q.isSuccess ? q.data : undefined;
const ORIGINS: Record<string, string> = {
  composer: "Composer",
  dream: "Dream",
  chat: "Chat",
  mcp: "MCP",
  upload: "Upload",
};
const ACTIONS: Record<string, string> = {
  edit: "Edit",
  recreate: "Recreate",
  upscale: "Upscale",
  animate: "Animation",
  fix: "Fix",
  frame: "Frame",
};

/** A button that copies and shows a check in place for a moment. */
function CopyButton(props: { text: string; label: string; children?: unknown }) {
  const [done, setDone] = createSignal(false);
  const run = () => {
    void copy(props.text);
    setDone(true);
    setTimeout(() => setDone(false), 1200);
  };
  return (
    <Button
      size="sm"
      variant="ghost"
      class="-mr-2 tabular-nums"
      aria-label={props.label}
      onClick={run}
    >
      {props.children as never}
      <Icon of={done() ? Check : Copy} class="size-3.5" />
    </Button>
  );
}

const Row = (props: { label: string; children: unknown }) => (
  <div class="flex min-h-10 items-center justify-between gap-4 py-1.5 text-sm">
    <span class="shrink-0 text-muted">{props.label}</span>
    <span class="min-w-0 truncate text-right">{props.children as never}</span>
  </div>
);
const Section = (props: { title: string; children: unknown }) => (
  <section class="py-3">
    <h3 class="pb-1 text-xs font-medium text-muted">{props.title}</h3>
    {props.children as never}
  </section>
);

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
function Lineage(props: { item: Media }) {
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
                <a
                  href={`#${viewerPath(m)}`}
                  class={[
                    "flex items-center gap-3 rounded-md p-1.5 hover:bg-default",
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
                </a>
              </li>
            )}
          </For>
        </ol>
      </Section>
    </Show>
  );
}

export function Details(props: { item: Media }) {
  const navigate = useNavigate();
  const models = useModels(),
    comparisons = useComparisons();
  const p = () => paramsOf(props.item);
  const [more, setMore] = createSignal(false);
  const comparison = () =>
    ready(comparisons)?.find((c) => c.variants?.some((v) => v.mediaIds?.includes(props.item.id)));
  const searchTag = (tag: string) => {
    const kind = props.item.kind as "image" | "video";
    setTransient(kind, {});
    choose(kind, { view: "all", q: tag });
    navigate(kind === "video" ? "/videos" : "/images");
  };
  const timing = () => props.item.timing;
  return (
    <div class="divide-y divide-separator">
      <section class="pb-3">
        <div class="flex items-start gap-2">
          <div class="min-w-0 flex-1">
            <p class="text-base font-medium">{props.item.title}</p>
            <Show when={props.item.notes}>
              <p class="mt-1 text-sm whitespace-pre-line text-muted">{props.item.notes}</p>
            </Show>
          </div>
          <Button size="sm" variant="ghost" class="-mr-2" onClick={() => openRename(props.item)}>
            <Icon of={PenLine} />
            Edit
          </Button>
        </div>
        <Show when={props.item.caption}>
          <p class={["mt-2 text-sm text-muted", { "line-clamp-5": !more() }]}>
            {props.item.caption}
          </p>
          <Show when={props.item.caption.length > 240 && !more()}>
            <button type="button" class="text-sm underline" onClick={() => setMore(true)}>
              More
            </button>
          </Show>
        </Show>
        <Show when={props.item.tags?.length}>
          <div class="mt-3 flex flex-wrap gap-1.5">
            <For each={props.item.tags}>
              {(t) => (
                <button
                  type="button"
                  onClick={() => searchTag(t)}
                  class="rounded-full bg-default px-2.5 py-1 text-xs hover:bg-default-hover"
                >
                  {t}
                </button>
              )}
            </For>
          </div>
        </Show>
      </section>
      <Section title="Origin">
        <Row label={ORIGINS[props.item.origin] ?? props.item.origin}>
          <Show when={props.item.origin === "chat"} fallback={props.item.originDetail ?? ""}>
            <a href="/next/chat" class="underline">
              Continue in Chat
            </a>
          </Show>
        </Row>
        <Show when={comparison()}>
          {(c) => (
            <Row label="Comparison">
              <a href={`/next/compare/${c().id}`} class="underline">
                Open Comparison
              </a>
            </Row>
          )}
        </Show>
      </Section>
      <Lineage item={props.item} />
      <Show when={props.item.prompt}>
        <Section title="Prompt">
          <p class="text-sm leading-relaxed">{props.item.prompt}</p>
          <div class="-ml-3">
            <CopyButton text={props.item.prompt} label="Copy Prompt">
              Copy Prompt
            </CopyButton>
          </div>
          <Show when={p().negativePrompt}>
            <p class="mt-2 text-sm text-muted">
              <span class="text-foreground">Negative: </span>
              {p().negativePrompt}
            </p>
          </Show>
        </Section>
      </Show>
      <Show when={props.item.model}>
        <Section title="Model">
          <Row label="Model">
            {modelName(ready(models), props.item.model)}
            {CLOUD_NAMES[props.item.model] ? " · Cloud" : ""}
          </Row>
          <For each={p().loras ?? []}>
            {(l) => (
              <Row label="LoRA">
                {l.name} · {l.strength}
              </Row>
            )}
          </For>
        </Section>
        <Section title="Settings">
          <Show when={p().guidance}>
            <Row label="Guidance">{p().guidance}</Row>
          </Show>
          <Show when={p().steps}>
            <Row label="Steps">{p().steps}</Row>
          </Show>
          <Show when={p().sampler}>
            <Row label="Sampler">
              {p().sampler} · {p().scheduler}
            </Row>
          </Show>
          <Show when={p().seed}>
            <Row label="Seed">
              <CopyButton text={String(p().seed)} label="Copy Seed">
                {p().seed}
              </CopyButton>
            </Row>
          </Show>
          <Show when={p().aspectRatio}>
            <Row label="Size">
              {p().aspectRatio} · {p().size?.replace("x", "×")}
            </Row>
          </Show>
        </Section>
      </Show>
      <Section title="Output">
        <Row label="Dimensions">
          {props.item.width} × {props.item.height}
        </Row>
        <Show when={props.item.duration}>
          <Row label="Length">{duration(props.item.duration)}</Row>
        </Show>
        <Row label="File">{props.item.fileName}</Row>
        <Show when={props.item.fileSize}>
          <Row label="File Size">{bytes(props.item.fileSize!)}</Row>
        </Show>
        <Row label="Type">{props.item.mime}</Row>
        <Row label="Made">{dateTime(props.item.createdAt)}</Row>
      </Section>
      <Show when={timing()?.startedAt}>
        <Section title="Timing">
          <Row label="Queue">{duration((timing()!.startedAt! - timing()!.queuedAt) / 1000)}</Row>
          <Row label="Active">{duration((timing()!.finishedAt - timing()!.startedAt!) / 1000)}</Row>
          <Row label="Total">{duration((timing()!.finishedAt - timing()!.queuedAt) / 1000)}</Row>
        </Section>
      </Show>
    </div>
  );
}
