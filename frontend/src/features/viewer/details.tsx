import { useNavigate } from "@solidjs/router";
import { PenLine } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { ready } from "../../queries/client";
import { useLibraryItems } from "../../queries/library";
import { useVersions } from "../../queries/media";
import { modelName, useCloudModels, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { DetailSection as Section } from "../../ui/detail-section";
import { Icon } from "../../ui/icon";
import { Row } from "../../ui/row";
import { openRename } from "../gallery/dialogs";
import { choose, setTransient } from "../gallery/state";
import { outputRows, referencesOf, settingRows, timingRows } from "./facts";
import { Lineage } from "./lineage";
import { useOpenViewer } from "./link";
import { ORIGINS, useOriginThread } from "./origin";

const link = "underline underline-offset-2";

/** Edits the title and notes; it sits in the header of wherever Details show. */
export const EditDetails = (props: { item: StoreMedia }) => (
  <Button size="sm" variant="ghost" onClick={() => openRename(props.item)}>
    <Icon of={PenLine} />
    Edit
  </Button>
);

/** The item's details: title and notes, origin, lineage, prompt, model, settings, file and timing. */
export function Details(props: { item: StoreMedia }) {
  const navigate = useNavigate();
  const openViewer = useOpenViewer();
  const originThread = useOriginThread();
  const models = useModels(),
    cloud = useCloudModels();
  const p = () => props.item.settings;
  // The item whose whole caption shows.
  const [more, setMore] = createSignal<number>();
  const expanded = () => more() === props.item.id;
  const peopleList = useLibraryItems(() => "people");
  const versions = useVersions(() => props.item.id);
  const searchTag = (tag: string) => {
    const kind = props.item.kind as "image" | "video";
    setTransient(kind, {});
    choose(kind, { view: "all", q: tag });
    navigate(kind === "video" ? "/videos" : "/images");
  };
  // An import's embedded generation metadata: its tool and model name (the prompt and seed are its own).
  const embedded = () => {
    const m = props.item.sourceMetadata as { metadata?: string; model_name?: string } | undefined;
    return m?.metadata ? { tool: m.metadata, model: m.model_name } : undefined;
  };
  const thread = () => originThread(props.item);
  // The saved people whose images the run took, with the places of those images in their list.
  const people = () =>
    (ready(peopleList) ?? []).flatMap((person) => {
      const ids = (person.data as { referenceIds?: number[] }).referenceIds ?? [];
      const used = referencesOf(props.item).map((r) => r.id);
      const places = ids.flatMap((id, i) =>
        used.includes(id) ? [i ? `Image ${i + 1}` : "Cover"] : [],
      );
      return places.length ? [`${person.name}: ${places.join(", ")}`] : [];
    });
  const rows = (list: [string, string | undefined][]) => (
    <For each={list.filter(([, v]) => v)} keyed={([label, v]) => `${label} ${v}`}>
      {(row) => (
        <Row dense label={row()[0]}>
          {row()[1]}
        </Row>
      )}
    </For>
  );
  const output = () =>
    outputRows(
      props.item,
      props.item.action === "upscale"
        ? ready(versions)?.find((v) => v.id === props.item.parentId)
        : undefined,
    );
  // A section's rows as Copy gives them: one "Label: value" line each.
  const text = (list: [string, string | undefined][]) =>
    list
      .filter(([, v]) => v)
      .map(([label, v]) => `${label}: ${v}`)
      .join("\n");
  const generation = (): [string, string | undefined][] => [
    [
      "Model",
      props.item.modelName + (cloud.data?.some((m) => m.id === props.item.model) ? " · Cloud" : ""),
    ],
    [
      "Ran On",
      p().served && p().served !== props.item.model
        ? modelName(ready(models), p().served!)
        : undefined,
    ],
    ["Fallback", props.item.fallback],
    ...(p().loras ?? []).map((l): [string, string] => [
      "LoRA",
      `${props.item.loraNames?.[l.name] ?? l.name} · ${l.strength}`,
    ]),
    ...settingRows(props.item),
  ];
  return (
    <div class="divide-y divide-separator">
      <Show
        when={props.item.title || props.item.notes || props.item.caption || props.item.tags?.length}
      >
        <section class="pb-2">
          <Show when={props.item.title}>
            <p class="text-base font-medium">{props.item.title}</p>
          </Show>
          <Show when={props.item.notes}>
            <p class="mt-1 text-sm whitespace-pre-line text-muted">{props.item.notes}</p>
          </Show>
          <Show when={props.item.caption}>
            <p class={["mt-2 text-sm text-muted", { "line-clamp-5": !expanded() }]}>
              {props.item.caption}
            </p>
            <Show when={props.item.caption.length > 240 && !expanded()}>
              <button
                type="button"
                class="text-sm underline"
                onClick={() => setMore(props.item.id)}
              >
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
                    class="rounded-md bg-default px-2.5 py-1 text-xs hover:bg-default-hover"
                  >
                    {t}
                  </button>
                )}
              </For>
            </div>
          </Show>
        </section>
      </Show>
      <Lineage item={props.item}>
        <Row dense label="Origin">
          <Show
            when={thread()}
            fallback={
              (ORIGINS[props.item.origin] ?? props.item.origin) +
              (props.item.originDetail ? ` · ${props.item.originDetail}` : "")
            }
          >
            {(t) => (
              <Show
                when={t().href}
                fallback={
                  <button type="button" class={link} title={t().label} onClick={() => t().open?.()}>
                    {ORIGINS[props.item.origin] ?? props.item.origin}
                  </button>
                }
              >
                <a href={t().href} target="_blank" rel="noreferrer" title={t().label} class={link}>
                  {ORIGINS[props.item.origin] ?? props.item.origin}
                </a>
              </Show>
            )}
          </Show>
        </Row>
        <Show when={props.item.comparisonId}>
          {(id) => (
            <Row dense label="Comparison">
              <button type="button" class={link} onClick={() => navigate(`/compare/${id()}`)}>
                Open Comparison
              </button>
            </Row>
          )}
        </Show>
      </Lineage>
      <Show when={props.item.prompt}>
        <Section title="Prompt" copy={{ text: props.item.prompt, label: "Copy Prompt" }}>
          <p class="text-sm leading-relaxed">{props.item.prompt}</p>
          <Show when={p().negative}>
            <p class="mt-2 text-sm text-muted">
              <span class="text-foreground">Negative: </span>
              {p().negative}
            </p>
          </Show>
        </Section>
      </Show>
      <Show when={p().sent || p().sentNegative}>
        <Section
          title="Sent Prompt"
          copy={{ text: p().sent || props.item.prompt, label: "Copy Sent Prompt" }}
        >
          <p class="text-sm leading-relaxed">{p().sent || props.item.prompt}</p>
          <Show when={p().sentNegative}>
            <p class="mt-2 text-sm text-muted">
              <span class="text-foreground">Negative: </span>
              {p().sentNegative}
            </p>
          </Show>
        </Section>
      </Show>
      <Show when={referencesOf(props.item).length}>
        <Section title="References">
          <div class="flex flex-wrap gap-2">
            <For each={referencesOf(props.item)}>
              {(r) => (
                <button
                  type="button"
                  aria-label={`Open ${r.role}`}
                  title={r.role}
                  onClick={() => openViewer({ id: r.id, kind: "image" })}
                >
                  <img
                    src={thumbUrl(r)}
                    alt=""
                    class="size-12 rounded-sm bg-default object-cover"
                  />
                </button>
              )}
            </For>
          </div>
          <For each={people()}>{(line) => <p class="mt-2 text-sm">{line}</p>}</For>
        </Section>
      </Show>
      <Show when={props.item.model}>
        <Section title="Generation" copy={{ text: text(generation()), label: "Copy Generation" }}>
          <Row dense label="Model">
            {props.item.modelName}
            {cloud.data?.some((m) => m.id === props.item.model) ? " · Cloud" : ""}
          </Row>
          <Show when={p().served && p().served !== props.item.model}>
            <Row dense label="Ran On">
              {modelName(ready(models), p().served!)}
            </Row>
          </Show>
          <Show when={props.item.fallback}>
            <Row dense label="Fallback">
              {props.item.fallback}
            </Row>
          </Show>
          <For each={p().loras}>
            {(l) => (
              <Row dense label="LoRA">
                {props.item.loraNames?.[l.name] ?? l.name} · {l.strength}
              </Row>
            )}
          </For>
          {rows(settingRows(props.item))}
        </Section>
      </Show>
      <Show when={embedded()}>
        {(e) => (
          <Section
            title="Embedded Metadata"
            copy={{
              text: text([
                ["Made With", e().tool],
                ["Model", e().model],
              ]),
              label: "Copy Embedded Metadata",
            }}
          >
            {rows([
              ["Made With", e().tool],
              ["Model", e().model],
            ])}
          </Section>
        )}
      </Show>
      <Section title="Output" copy={{ text: text(output()), label: "Copy Output" }}>
        {rows(output())}
      </Section>
      <Show when={props.item.timing}>
        <Section title="Timing" copy={{ text: text(timingRows(props.item)), label: "Copy Timing" }}>
          {rows(timingRows(props.item))}
        </Section>
      </Show>
    </div>
  );
}
