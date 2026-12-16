import { useNavigate } from "@solidjs/router";
import { PenLine } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { ready } from "../../queries/client";
import { useVersions } from "../../queries/media";
import { modelName, useCloudModels, useModels } from "../../queries/models";
import { isAdmin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { CopyButton } from "../../ui/copy-button";
import { DetailSection as Section } from "../../ui/detail-section";
import { Icon } from "../../ui/icon";
import { Row } from "../../ui/row";
import { openRename } from "../gallery/dialogs";
import { choose, setTransient } from "../gallery/state";
import { outputRows, referencesOf, settingRows, timingRows } from "./facts";
import { Lineage } from "./lineage";
import { useOpenViewer } from "./link";
import { OriginRows } from "./origin-rows";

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
  const me = useMe();
  const models = useModels(),
    cloud = useCloudModels();
  const p = () => props.item.settings;
  // The item whose whole caption shows.
  const [more, setMore] = createSignal<number>();
  const expanded = () => more() === props.item.id;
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
            <div class="flex items-start justify-between gap-2">
              <p class="text-base font-medium">{props.item.title}</p>
              <CopyButton text={props.item.title} label="Copy Title" class="-my-1 -mr-2" />
            </div>
          </Show>
          <Show when={props.item.notes}>
            <div class="mt-1 flex items-start justify-between gap-2">
              <p class="text-sm whitespace-pre-line text-muted">{props.item.notes}</p>
              <CopyButton text={props.item.notes} label="Copy Notes" class="-my-1 -mr-2" />
            </div>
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
        <OriginRows item={props.item} />
      </Lineage>
      <Show when={props.item.prompt}>
        <Section title="Prompt" copy={{ text: props.item.prompt, label: "Copy Prompt" }}>
          <p class="text-sm leading-relaxed">{props.item.prompt}</p>
          <Show when={p().negative}>
            {(negative) => (
              <div class="mt-2 flex items-start justify-between gap-2">
                <p class="text-sm text-muted">
                  <span class="text-foreground">Negative: </span>
                  {negative()}
                </p>
                <CopyButton text={negative()} label="Copy Negative" class="-my-1 -mr-2" />
              </div>
            )}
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
        </Section>
      </Show>
      <Show when={props.item.model}>
        <Section title="Generation" copy={{ text: text(generation()), label: "Copy Generation" }}>
          <Row dense label="Model">
            {props.item.modelName}
            {cloud.data?.some((m) => m.id === props.item.model) ? " · Cloud" : ""}
          </Row>
          <Show when={isAdmin(me) && props.item.modelName !== props.item.model}>
            <Row dense label="Model ID">
              {props.item.model}
            </Row>
          </Show>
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
