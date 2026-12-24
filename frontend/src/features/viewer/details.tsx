import { useNavigate } from "@solidjs/router";
import { PenLine } from "lucide";
import { createMemo, For, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { named } from "../../data/core";
import { follow } from "../../lib/link";
import { collate } from "../../lib/sort";
import { ready } from "../../queries/client";
import { useDetail, useUpscales, useVersions } from "../../queries/media";
import { useCloudModels, useModelNameOrId, useModels } from "../../queries/models";
import { isAdmin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { CopyButton } from "../../ui/copy-button";
import { DetailSection as Section } from "../../ui/detail-section";
import { Icon } from "../../ui/icon";
import { LongText } from "../../ui/long-text";
import { DetailLink, Row } from "../../ui/row";
import { NameOrId } from "../../ui/stored-id";
import { TagList } from "../../ui/tag-list";
import { openRename } from "../gallery/dialogs";
import { choose, GALLERIES, setTransient, showFacet, type Kind } from "../gallery/state";
import { outputRows, plainModelName, settingRows, timingRows } from "./facts";
import { Lineage } from "./lineage";
import { useUpscaleNames } from "./upscale";

/** The item's details, once its versions first land, so nothing moves down when they do. */
export function Details(props: { item: StoreMedia }) {
  const versions = useVersions(() => props.item.id);
  const settled = createMemo<boolean>((was) => !!was || !versions.isPending);
  return (
    <Show when={settled()}>
      <Body item={props.item} />
    </Show>
  );
}

/** Title, notes, caption and tags, then prompt, generation, versions and origin, file, and timing. */
function Body(props: { item: StoreMedia }) {
  const navigate = useNavigate();
  const models = useModels(),
    modelName = useModelNameOrId(),
    cloud = useCloudModels();
  const me = useMe();
  const admin = () => isAdmin(me);
  const p = () => props.item.settings;
  const versions = useVersions(() => props.item.id);
  // A list's copy of the item lacks its file size and timing, which only its own read carries.
  const detail = useDetail(() => props.item.id);
  const full = (): StoreMedia => ({ ...props.item, ...ready(detail) });
  const kind = () => props.item.kind as Kind;
  const searchTag = (tag: string) => {
    setTransient(kind(), {});
    choose(kind(), { view: "all", q: tag });
    navigate(GALLERIES[kind()]);
  };
  // An import's embedded generation metadata: its tool and model name (the prompt and seed are its own).
  const embedded = () => {
    const m = props.item.sourceMetadata as { metadata?: string; model_name?: string } | undefined;
    return m?.metadata ? { tool: m.metadata, model: m.model_name } : undefined;
  };
  // Rows sort by label, as the owner asked; Timing keeps its order, which is the order things happened.
  // A row marked stored holds an ID nothing names any more.
  // A model's or LoRA's row opens the gallery filtered to it.
  type Fact = [label: string, value: string | undefined, stored?: boolean, facet?: Facet];
  type Facet = ["model" | "lora", string];
  const showIn = (f: Facet) => showFacet(navigate, kind(), ...f);
  const shown = (list: Fact[], keep = false) => {
    const out = list.filter(([, v]) => v);
    return keep ? out : out.sort(([a], [b]) => collate(a, b));
  };
  // A section's rows as Copy gives them: one "Label: value" line each.
  const text = (list: Fact[], keep = false) =>
    shown(list, keep)
      .map(([label, v]) => `${label}: ${v}`)
      .join("\n");
  const rows = (list: Fact[], keep = false) => (
    <For each={shown(list, keep)} keyed={([label, v]) => `${label} ${v}`}>
      {(row) => (
        <Row dense label={row()[0]} class="tabular-nums">
          {row()[2] ? (
            <NameOrId id={row()[1]!} />
          ) : row()[3] ? (
            <DetailLink
              href={GALLERIES[kind()]}
              title="Show in Gallery"
              // oxlint-disable-next-line solid/reactivity -- a click calls it
              onClick={(e: MouseEvent) => follow(e, () => showIn(row()[3]!))}
            >
              {row()[1]}
            </DetailLink>
          ) : (
            row()[1]
          )}
        </Row>
      )}
    </For>
  );
  // The upscale on screen: the one shown in the item's place, or the item when it is an upscale.
  const upscaleOf = () =>
    props.item.upscaleId
      ? props.item.id
      : props.item.action === "upscale"
        ? props.item.parentId
        : undefined;
  const upscales = useUpscales(
    () => upscaleOf() ?? 0,
    () => !!upscaleOf(),
  );
  const upscaleNames = useUpscaleNames();
  const upscale = () => {
    const all = (upscaleOf() && ready(upscales)) || [];
    const u = all.find((x) => x.id === (props.item.upscaleId ?? props.item.id));
    return u && upscaleNames.name(u, all);
  };
  const output = () =>
    outputRows(
      full(),
      props.item.action === "upscale"
        ? ready(versions)?.find((v) => v.id === props.item.parentId)
        : undefined,
      upscale(),
    );
  const modelRow = (): Fact => {
    const name = named(props.item.model, props.item.modelName);
    if (!name) return ["Model", props.item.model, true];
    const cloudy = cloud.data?.some((m) => m.id === props.item.model) ? " · Cloud" : "";
    return [
      "Model",
      (admin() ? name : plainModelName(name)) + cloudy,
      false,
      ["model", props.item.model],
    ];
  };
  const generation = (): Fact[] => [
    modelRow(),
    [
      "Ran On",
      admin() && p().served && p().served !== props.item.model ? modelName(p().served!) : undefined,
    ],
    ["Fallback", props.item.fallback],
    ...(p().loras ?? []).map((l): Fact => {
      const name = named(l.name, props.item.loraNames?.[l.name]);
      return ["LoRA", `${name ?? l.name} · ${l.strength}`, !name, ["lora", l.name]];
    }),
    ...settingRows(
      props.item,
      ready(models)?.find((m) => m.id === props.item.model)?.capabilities.audioKind === "music",
    ),
  ];
  return (
    <div class="divide-y divide-separator select-text">
      <section class="py-2">
        {/* A phone's bar cuts a long title short, so Details holds it whole, beside its Edit and Copy. */}
        <div class="flex min-h-11 items-start gap-2">
          <p class="mt-2.5 line-clamp-2 flex-1 text-base font-medium" title={props.item.title}>
            {props.item.title}
          </p>
          <Button
            size="sm"
            variant="ghost"
            label="Title & Notes"
            class={["mt-1 md:mt-1.5", { "-mr-2": !props.item.title }]}
            onClick={() => openRename(props.item)}
          >
            <Icon of={PenLine} />
          </Button>
          <Show when={props.item.title}>
            <CopyButton text={props.item.title} label="Copy Title" class="mt-1 -mr-2 md:mt-1.5" />
          </Show>
        </div>
        <Show when={props.item.notes}>
          <div class="flex items-start justify-between gap-2">
            <LongText of={props.item.id} class="whitespace-pre-line text-muted">
              {props.item.notes}
            </LongText>
            <CopyButton text={props.item.notes} label="Copy Notes" class="-my-1 -mr-2" />
          </div>
        </Show>
        <Show when={props.item.caption}>
          <LongText of={props.item.id} class="mt-2 text-muted">
            {props.item.caption}
          </LongText>
        </Show>
        <Show when={props.item.tags?.length}>
          <div class="mt-2">
            <TagList
              items={props.item.tags!.toSorted(collate)}
              of={props.item.id}
              class="gap-1.5 pointer-coarse:gap-y-3"
            >
              {(t) => (
                <Chip size="sm" onClick={() => searchTag(t)}>
                  {t}
                </Chip>
              )}
            </TagList>
          </div>
        </Show>
      </section>
      {/* A sound's words are on its stage. */}
      <Show when={props.item.kind !== "audio" && props.item.prompt}>
        <Section title="Prompt" copy={{ text: props.item.prompt, label: "Copy Prompt" }}>
          <LongText of={props.item.id}>{props.item.prompt}</LongText>
          <Show when={p().negative}>
            {(negative) => (
              <div class="mt-2 flex items-start justify-between gap-2">
                <LongText of={props.item.id} class="text-muted">
                  <span class="text-foreground">Negative: </span>
                  {negative()}
                </LongText>
                <CopyButton text={negative()} label="Copy Negative Prompt" class="-my-1 -mr-2" />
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
          <LongText of={props.item.id}>{p().sent || props.item.prompt}</LongText>
          <Show when={p().sentNegative}>
            <LongText of={props.item.id} class="mt-2 text-muted">
              <span class="text-foreground">Negative: </span>
              {p().sentNegative}
            </LongText>
          </Show>
        </Section>
      </Show>
      <Show when={props.item.model}>
        <Section title="Generation" copy={{ text: text(generation()), label: "Copy Generation" }}>
          {rows(generation())}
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
      <Lineage item={props.item} />
      <Section title="File" copy={{ text: text(output()), label: "Copy File" }}>
        {rows(output())}
      </Section>
      <Show when={shown(timingRows(full()), true).length}>
        <Section
          title="Timing"
          copy={{ text: text(timingRows(full()), true), label: "Copy Timing" }}
        >
          {rows(timingRows(full()), true)}
        </Section>
      </Show>
    </div>
  );
}
